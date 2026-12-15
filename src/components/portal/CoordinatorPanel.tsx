import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CalendarClock, Users, MessageSquareText, FilePen, Home, Plus, Phone, Send, LogOut, FileSpreadsheet, Sun } from 'lucide-react';
import { Property, OwnerSubmission } from '../../types';
import { fetchPropertyPrivateOwner, subscribeToViewingRequests, saveAccount, savePropertyPrivateOwner, stripPublicOwnerContact, savePropertyImageHashes } from '../../services/firebaseService';
import { imageHashes } from '../../services/imageFingerprint';
import { WhenPicker, WhenValue, formatWhen } from '../common/WhenPicker';
import { ViewingRequest } from '../../types';
import * as XLSX from 'xlsx';
import {
  UnitViewing, ChangeRequest, FieldAgent, FieldTrip, FieldFeedback, TripUnit,
  subscribeAllUnitViewings, subscribeAllChangeRequests, subscribeFieldAgents, subscribeTrips, subscribeFieldFeedback,
  createUnitViewing, renotifyOwner, findBrokerContact, deleteUnitViewing, setViewingStatus, resolveChangeRequest, saveFieldAgent, nextInLine, createTrip,
  acceptOwnerProposal, askClientAboutProposal, counterProposeToOwner, cancelViewing,
  saraConfirmFeedback, rejectFeedback, deleteFeedback, salesConfirmFeedback, subscribeAllOwnerFeedback, deleteOwnerFeedback, OwnerFeedback, groupFeedback, groupTitle, setTripClient, notifyBroker, revealOwnerToSara, markTripDone, cancelViewingRequest,
} from '../../services/portalService';
import { subscribeToSalesAgents } from '../../services/firebaseService';
import { SalesAgent } from '../../types';
import { brokerEscalation, minsText, MAX_SLOTS } from '../../services/brokerEscalation';
import { Voice, Stars } from './SalesFeedbackInbox';
import { PortalShell, Card, Chip, Btn, fmt, since } from './PortalShell';
import { waLink } from '../../utils/helpers';
import { MorningRollCall } from './MorningRollCall';
import { SimilarUnitsWarning } from '../admin/SimilarUnitsWarning';

/*
  لوحة سارة (مسؤولة الملاك) والأدمن:
  المعاينات مع الملاك · مندوبين المعاينات بالدور · الفيدباك · طلبات التعديل · الشقق الجديدة
*/
interface Props {
  name: string;
  isAdmin: boolean;
  properties: Property[];
  submissions: OwnerSubmission[];
  logoUrl?: string;
  onApproveSubmission: (s: OwnerSubmission) => void;
  onRejectSubmission: (id: string) => void;
  onUpdateSubmission?: (s: OwnerSubmission) => void;
  onClose: () => void;
  onLogout: () => void;
}

const wa = (phone: string, text: string) => waLink(phone, text);
const input = 'w-full min-h-12 rounded-[14px] bg-white border border-[#E7DFCF] px-4 py-3 text-sm placeholder:text-[#A8A196]';
const mapLink = (p: Property) => {
  const loc = (p.location || '').trim();
  if (/^https?:\/\//.test(loc)) return loc;
  return `https://maps.google.com/?q=${encodeURIComponent(`${loc || p.neighborhood} الهضبة الوسطى المقطم`)}`;
};

export const CoordinatorPanel: React.FC<Props> = ({ name, isAdmin, properties, submissions, logoUrl, onApproveSubmission, onRejectSubmission, onUpdateSubmission, onClose, onLogout }) => {
  const [tab, setTab] = useState('viewings');
  const [tripSeed, setTripSeed] = useState<TripSeed | null>(null);
  const [viewings, setViewings] = useState<UnitViewing[]>([]);
  const [changes, setChanges] = useState<ChangeRequest[]>([]);
  const [agents, setAgents] = useState<FieldAgent[]>([]);
  const [trips, setTrips] = useState<FieldTrip[]>([]);
  const [fbs, setFbs] = useState<FieldFeedback[]>([]);
  const [, tick] = useState(0);

  useEffect(() => {
    const u = [subscribeAllUnitViewings(setViewings), subscribeAllChangeRequests(setChanges), subscribeFieldAgents(setAgents), subscribeTrips(setTrips), subscribeFieldFeedback(setFbs)];
    const t = setInterval(() => tick((x) => x + 1), 60000);
    return () => { u.forEach((f) => f()); clearInterval(t); };
  }, []);

  const pendingV = viewings.filter((v) => v.ownerStatus === 'pending').length;
  const pendingC = changes.filter((c) => c.status === 'pending').length;
  const pendingS = submissions.filter((s) => s.status === 'pending').length;
  const pendingF = fbs.filter((f) => f.stage === 'submitted').length;

  return (
    <PortalShell
      title={name || 'مسؤولة الملاك'} subtitle={isAdmin ? 'الإدارة · الملاك والمعاينات' : 'مسؤولة الملاك'} logoUrl={logoUrl}
      badge={pendingV + pendingC + pendingS + pendingF ? { text: `${pendingV + pendingC + pendingS + pendingF} محتاجين رد`, tone: 'red' } : undefined}
      tabs={[
        { key: 'viewings', label: 'المعاينات', icon: <CalendarClock size={18} />, badge: pendingV, hint: 'طلب السيلز ← كلّمي المالك أو البروكر ← اتأكدت ← ابعتيها للمندوب' },
        { key: 'agents', label: 'المندوبين', icon: <Users size={18} />, hint: 'مشوار جديد، الدور على مين، وكل مشوار لحد ما الفيدباك يوصل' },
        { key: 'rollcall', label: 'نداء الصباح', icon: <Sun size={18} />, hint: 'مين من المندوبين جاهز ينزل النهارده' },
        { key: 'feedback', label: 'الفيدباك', icon: <MessageSquareText size={18} />, badge: pendingF, hint: 'راجعي رأي العميل بعد المعاينة وابعتيه للسيلز' },
        { key: 'changes', label: 'التعديلات', icon: <FilePen size={18} />, badge: pendingC, hint: 'طلبات الملاك يغيّروا سعر أو بيانات شقتهم' },
        { key: 'units', label: 'شقق جديدة', icon: <Home size={18} />, badge: pendingS, hint: 'عروض الملاك اللي مستنية مراجعة قبل ما تتنشر' },
        ...(isAdmin ? [{ key: 'excel', label: 'شيت الملاك', icon: <FileSpreadsheet size={18} />, hint: 'بيانات الملاك وأرقامهم — للإدارة بس' }] : []),
      ]}
      active={tab} onTab={setTab} onClose={onClose}
      footer={<button onClick={onLogout} className="w-full px-4 py-3 rounded-xl text-sm text-[#F0776A] hover:bg-white/10 text-right flex items-center gap-2"><LogOut size={16} />خروج</button>}
    >
      {tab === 'viewings' && <ViewingsTab viewings={viewings} properties={properties} isAdmin={isAdmin} byName={name} onSendToAgent={(code, label, at, sales) => { setTripSeed({ code, label, at, ...sales, n: Date.now() }); setTab('agents'); }} />}
      {tab === 'agents' && <AgentsTab agents={agents} trips={trips} fbs={fbs} viewings={viewings} properties={properties} isAdmin={isAdmin} seed={tripSeed} />}
      {tab === 'rollcall' && <MorningRollCall agents={agents} />}
      {tab === 'feedback' && <FeedbackTab fbs={fbs} trips={trips} agents={agents} isAdmin={isAdmin} />}
      {tab === 'changes' && <ChangesTab changes={changes} />}
      {tab === 'excel' && isAdmin && <OwnersExcelTab properties={properties} />}
      {tab === 'units' && <UnitsTab submissions={submissions} properties={properties} byName={name || 'الإدارة'} onApprove={onApproveSubmission} onReject={onRejectSubmission} onUpdateSubmission={onUpdateSubmission} />}
    </PortalShell>
  );
};

type TripSeed = { code: string; label: string; at?: number; salesAgentId?: string; salesAgentName?: string; clientName?: string; clientPhone?: string; leadId?: string; n?: number };

// ---------------- المعاينات ----------------
/* المالك اقترح ميعاد تاني: سارة تقبله، أو تسأل العميل، أو تقترح ميعاد تالت. الإلغاء آخر حاجة. */
const RescheduleActions: React.FC<{ v: UnitViewing; byName: string }> = ({ v, byName }) => {
  const [mode, setMode] = useState<null | 'counter'>(null);
  const [alt, setAlt] = useState<WhenValue | null>(null);
  const [busy, setBusy] = useState('');
  const proposed = v.ownerProposedText || v.ownerNote || '';

  if (mode === 'counter') {
    return (
      <div className="flex flex-col gap-2 rounded-2xl bg-[#FBF8F1] border border-[#E8D3A6] p-3">
        <p className="text-xs font-bold text-[#6E5418]">اقترحي ميعاد تالت على المالك</p>
        <WhenPicker value={alt} onChange={setAlt} quick={false} label="الميعاد الجديد" />
        <div className="grid grid-cols-2 gap-2">
          <Btn tone="light" className="text-xs !px-2" onClick={() => { setMode(null); setAlt(null); }}>رجوع</Btn>
          <Btn className="text-xs !px-2" disabled={!alt || !!busy}
            onClick={async () => { setBusy('x'); try { await counterProposeToOwner(v, alt!.label, alt!.at); } finally { setBusy(''); setMode(null); } }}>
            ابعتي للمالك
          </Btn>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2 rounded-2xl bg-[#FBF8F1] border border-[#E8D3A6] p-3">
      <p className="text-xs text-[#6E5418]">
        المالك اقترح: <b className="text-[#141414]">{proposed || 'من غير ميعاد محدد'}</b>
        {v.clientAskedAt ? ' · اتبعت للسيلز يسأل العميل' : ''}
      </p>
      <div className="grid grid-cols-3 gap-2">
        <Btn tone="green" className="text-xs !px-2" disabled={!!busy}
          onClick={async () => { setBusy('a'); try { await acceptOwnerProposal(v); } finally { setBusy(''); } }}>
          يناسبنا · أكّدي
        </Btn>
        <Btn tone="blue" className="text-xs !px-2" disabled={!!busy || !v.leadId}
          title={v.leadId ? '' : 'المعاينة دي مش مربوطة بعميل'}
          onClick={async () => { setBusy('b'); try { await askClientAboutProposal(v, byName); } finally { setBusy(''); } }}>
          اسألي العميل
        </Btn>
        <Btn tone="light" className="text-xs !px-2" onClick={() => setMode('counter')}>ميعاد تالت</Btn>
      </div>
      <button
        onClick={() => { const r = window.prompt('سبب الإلغاء؟ (هيتسجل في رحلة العميل)'); if (r && r.trim()) cancelViewing(v.id, r.trim()); }}
        className="self-start text-[11px] font-bold text-[#C2412D]"
      >
        إلغاء المعاينة
      </button>
    </div>
  );
};

const ViewingsTab: React.FC<{ viewings: UnitViewing[]; properties: Property[]; isAdmin: boolean; byName: string; onSendToAgent: (code: string, label: string, at?: number, sales?: { salesAgentId?: string; salesAgentName?: string; clientName?: string; clientPhone?: string; leadId?: string }) => void }> = ({ viewings, properties, isAdmin, byName, onSendToAgent }) => {
  const [code, setCode] = useState('');
  const [time, setTime] = useState<WhenValue | null>(null);
  const [note, setNote] = useState('');
  const [reqs, setReqs] = useState<ViewingRequest[]>([]);
  const [fromReq, setFromReq] = useState<ViewingRequest | null>(null);
  const [owners, setOwners] = useState<Record<string, string>>({});
  useEffect(() => subscribeToViewingRequests(null, setReqs), []);
  const converted = new Set(viewings.map((v) => v.sourceRequestId).filter(Boolean));
  const openReqs = reqs.filter((r) => !converted.has(r.id) && !['cancelled', 'canceled', 'completed', 'done'].includes(String(r.status)));
  useEffect(() => {
    [...openReqs.map((r) => r.propertyId), ...viewings.map((v) => v.propertyId)].forEach((pid) => {
      if (pid && owners[pid] === undefined) fetchPropertyPrivateOwner(pid).then((d) => setOwners((o) => ({ ...o, [pid]: d?.ownerName || '' })));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openReqs.length, viewings.length]);
  const [busy, setBusy] = useState(false);
  /* على الموبايل الفورم مقفول لحد ما تحتاجه — الطلبات المستنية هي اللي تبان الأول */
  const [formOpen, setFormOpen] = useState(false);
  const formRef = useRef<HTMLDivElement>(null);
  const p = properties.find((x) => x.code.toUpperCase() === code.trim().toUpperCase());
  const [phones, setPhones] = useState<Record<string, string>>({});
  const phoneOf = async (v: UnitViewing) => {
    if (phones[v.id] !== undefined) return phones[v.id];
    const d = await fetchPropertyPrivateOwner(v.propertyId);
    const ph = d?.ownerPhone || '';
    setPhones((s) => ({ ...s, [v.id]: ph }));
    return ph;
  };
  const active = viewings.filter((v) => v.ownerStatus !== 'done' && v.ownerStatus !== 'canceled');

  /* بيانات البروكر صاحب الوحدة — ده اللي سارة بتتعامل معاه، مش المالك */
  const [brokers, setBrokers] = useState<Record<string, { name: string; phone: string } | null>>({});
  useEffect(() => {
    [...active, ...openReqs].forEach((v: any) => {
      const bid = v.brokerId;
      if (bid && brokers[bid] === undefined) findBrokerContact(bid).then((b) => setBrokers((s) => ({ ...s, [bid]: b })));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active.length, openReqs.length]);

  /* عدّى ٤٥ دقيقة والبروكر مردّش: رقم المالك يتكشف لسارة لوحده،
     والمعاينة تتعلّم إن البروكر فاتت عليه. بيتنفّذ مرة واحدة. */
  useEffect(() => {
    const t = Date.now();
    active.forEach((v) => {
      const e = brokerEscalation(v, t);
      if (e.active && e.shouldReveal && !e.revealed) revealOwnerToSara(v).catch(() => {});
    });
  });

  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <div ref={formRef} className="lg:col-span-1 scroll-mt-4">
      <Card className="content-start">
        <button type="button" onClick={() => setFormOpen((o) => !o)} className="flex items-center justify-between gap-2 text-right lg:pointer-events-none">
          <span className="font-readex font-semibold text-[17px] flex items-center gap-2"><span className="lg:hidden w-8 h-8 rounded-xl bg-[#17150F] text-[#F5F0E6] flex items-center justify-center"><Plus size={16} /></span>معاينة جديدة</span>
          <span className="lg:hidden text-[12px] font-bold text-[#8E6C1F]">{formOpen ? 'اقفل' : 'افتح'}</span>
        </button>
        <div className={`${formOpen ? 'flex' : 'hidden lg:flex'} flex-col gap-3`}>
        <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="كود الشقة (مثلاً H1128)" dir="ltr" className={`${input} font-mono`} list="codes" />
        <datalist id="codes">{properties.map((x) => <option key={x.id} value={x.code}>{x.title}</option>)}</datalist>
        {p ? <p className="text-sm text-[#1E7A45]">✓ {p.title}{p.brokerId ? ' · وحدة بروكر' : ''}</p> : code && <p className="text-sm text-[#C2412D]">الكود مش موجود</p>}
        {fromReq && <p className="text-xs rounded-xl bg-[#FBF8F1] border border-[#E8D3A6] p-2">طلب من السيلز <b>{fromReq.requestingAgentName}</b> · العميل يفضّل: {fromReq.clientPreferredTime}</p>}
        {p && <p className="text-xs text-[#6B665C]">المالك: <b>{owners[p.id] || '...'}</b></p>}
        <WhenPicker value={time} onChange={setTime} quick={false} label="ميعاد المعاينة" />
        <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="وصف العميل (من غير اسم ولا رقم)" className={input} />
        <Btn disabled={!p || !time || busy} onClick={async () => {
          setBusy(true);
          try {
            await createUnitViewing({
              propertyId: p!.id, propertyCode: p!.code, propertyTitle: p!.title, brokerId: p!.brokerId,
              scheduledText: time!.label, scheduledAt: time!.at, clientNote: note, ownerName: owners[p!.id] || '',
              sourceRequestId: fromReq?.id, salesAgentId: fromReq?.requestingAgentId, salesAgentName: fromReq?.requestingAgentName,
            });
            // تبليغ فوري بالواتساب للمالك أو البروكر
            const link = p!.brokerId
              ? await findBrokerContact(p!.brokerId).then((b) => b?.phone ? wa(b.phone, `أهلاً ${b.name}، في طلب معاينة على وحدتك ${p!.code} ${time!.label}. ادخل بوابة البروكر على elsab3.com وأكّدها مع المالك. — سارة · السبع للعقارات`) : '')
              : (owners[p!.id] !== undefined ? await fetchPropertyPrivateOwner(p!.id).then((d) => d?.ownerPhone ? wa(d.ownerPhone, `أهلاً ${d.ownerName || ''}، في معاينة على شقتك ${p!.code} ${time!.label}. أكّدها من بوابة الملاك على elsab3.com أو رد هنا. — سارة · السبع للعقارات`) : '') : '');
            if (link) window.open(link, '_blank');
            setCode(''); setTime(null); setNote(''); setFromReq(null);
          } finally { setBusy(false); }
        }}>بلّغ {p?.brokerId ? 'البروكر' : 'المالك'}</Btn>
        </div>
      </Card>
      </div>
      <div className="lg:col-span-2 grid gap-3 content-start">
        {isAdmin && <BrokerScoreCard viewings={viewings} brokers={brokers} />}
        {openReqs.map((r) => (
          <Card key={r.id} tone="gold">
            <div className="flex flex-wrap justify-between items-center gap-2">
              <span className="flex items-center gap-2 font-bold"><span className="font-mono text-[15px] px-2.5 py-0.5 rounded-xl bg-white">{r.propertyCode}</span>{r.clientPreferredTime || 'من غير ميعاد'}</span>
              <Chip tone="gold">طلب من السيلز · {since((r as any).createdAtTimestamp || Date.now())}</Chip>
            </div>
            <p className="text-sm text-[#6B665C]">
              {r.propertyTitle} · السيلز: <b>{r.requestingAgentName || '—'}</b> · المالك: <b>{owners[r.propertyId] || '—'}</b>
            </p>
            <Btn onClick={() => { setFromReq(r); setCode(r.propertyCode); setFormOpen(true); setTimeout(() => formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60); }}>كلّمي المالك وحددي الميعاد</Btn>
            {/* مؤقتاً لحد ما أرقام الملاك تتسجّل: المعاينة تتحط في مشوار
                مع المندوب على طول، وسارة بتأكد إنها اتعملت */}
            <div className="grid grid-cols-2 gap-2">
              <Btn tone="gold" className="!px-2 text-xs" onClick={() => onSendToAgent(r.propertyCode, r.clientPreferredTime || '', r.scheduledAtTimestamp, { salesAgentId: r.requestingAgentId, salesAgentName: r.requestingAgentName, clientName: r.clientName, clientPhone: r.clientPhone, leadId: r.leadId })}>
                <Send size={14} />حطّيه في مشوار
              </Btn>
              <Btn tone="danger" className="!px-2 text-xs" onClick={async () => {
                const why = window.prompt(`تمسحي طلب ${r.propertyCode}؟ اكتبي السبب (السيلز هيشوفه)`, 'طلب قديم');
                if (!why || !why.trim()) return;
                try { await cancelViewingRequest(r.id, why.trim()); }
                catch (e: any) { alert(`المسح مانجحش — ${e?.code === 'permission-denied' ? 'الصلاحيات رافضة' : 'جرّبي تاني'}`); }
              }}>امسح الطلب</Btn>
            </div>
          </Card>
        ))}
        {active.length === 0 && !openReqs.length && <p className="text-center text-sm text-[#6F695D] py-14 rounded-[24px] border border-dashed border-[#D8D0BF]">مفيش معاينات مفتوحة دلوقتي</p>}
        {active.map((v) => {
          const late = v.ownerStatus === 'pending' && Date.now() - v.lastNotifiedAt > 15 * 60000;
          const esc = brokerEscalation(v, Date.now());
          const br = v.brokerId ? brokers[v.brokerId] : null;
          const brokerMsg = `أهلاً ${br?.name || ''}، في طلب معاينة على وحدتك ${v.propertyCode} ${v.scheduledText}. كلّم المالك وأكّدها من بوابة البروكر على elsab3.com. — سارة · السبع للعقارات`;
          return (
            <Card key={v.id} tone={v.ownerStatus === 'pending' ? 'alert' : undefined}>
              <div className="flex flex-wrap justify-between gap-2">
                <span className="flex items-center gap-2 font-bold"><span className="font-mono text-[15px] px-2.5 py-0.5 rounded-xl bg-[#F1EADC]">{v.propertyCode}</span>{v.scheduledText}</span>
                {v.ownerStatus === 'pending' ? <Chip tone="red">{v.brokerId ? 'البروكر' : 'المالك'} ما ردّش · {since(v.lastNotifiedAt)}</Chip>
                  : v.ownerStatus === 'confirmed' ? <Chip tone="green">اتأكدت {v.brokerConfirmedTime || ''}</Chip>
                  : v.ownerStatus === 'canceled' ? <Chip tone="grey">اتلغت{v.canceledReason ? ` · ${v.canceledReason}` : ''}</Chip>
                  : <Chip tone="gold">طلب ميعاد تاني: {v.ownerProposedText || v.ownerNote}</Chip>}
              </div>

              {/* وحدة بروكر: سارة بتتعامل مع البروكر. رقم المالك مقفول لحد ٤٥ دقيقة. */}
              {v.brokerId ? (
                <p className="text-sm text-[#6B665C]">
                  {v.propertyTitle} · البروكر: <b>{br?.name || v.brokerId}</b>
                  {v.salesAgentName ? ` · طلب ${v.salesAgentName}` : ''} · اتبلّغ {esc.notified} من {MAX_SLOTS}
                </p>
              ) : (
                <p className="text-sm text-[#6B665C]">{v.propertyTitle} · المالك: <b>{v.ownerName || owners[v.propertyId] || '—'}</b>{v.salesAgentName ? ` · طلب ${v.salesAgentName}` : ''} · اتبلّغ {v.notifyCount} مرة{late ? ' · فات ربع ساعة' : ''}</p>
              )}

              {/* شريط حالة التصعيد */}
              {esc.active && (
                esc.revealed ? (
                  <p className="text-xs font-bold rounded-xl bg-[#FBEDEA] border border-[#E8B5AC] text-[#9A2E1F] p-2.5 leading-6">
                    فات {minsText(esc.elapsedMs)} والبروكر مأكّدش. رقم المالك اتفتح لك دلوقتي — كلّميه إنتي، واتسجّلت على البروكر.
                  </p>
                ) : esc.dueNow ? (
                  <p className="text-xs font-bold rounded-xl bg-[#FBF8F1] border border-[#E8D3A6] text-[#6E5418] p-2.5 leading-6">
                    حان وقت التنبيه {esc.notified + 1} من {MAX_SLOTS} — دوسي "نبّه البروكر".
                  </p>
                ) : (
                  <p className="text-xs rounded-xl bg-[#F6F4EF] text-[#6B665C] p-2.5 leading-6">
                    التنبيه الجاي بعد {minsText(esc.nextDueInMs)} · رقم المالك بيتفتح بعد {minsText(Math.max(0, 45 * 60000 - esc.elapsedMs))}
                  </p>
                )
              )}

              {v.ownerStatus === 'pending' && v.brokerId && (
                <>
                  <div className="grid grid-cols-3 gap-2">
                    <Btn tone={esc.dueNow ? 'green' : 'light'} className="!px-2 text-xs"
                      onClick={() => { if (br?.phone) window.open(wa(br.phone, brokerMsg)); else alert('مفيش رقم للبروكر ده'); notifyBroker(v).catch(() => {}); }}>
                      نبّه البروكر
                    </Btn>
                    <Btn tone="blue" className="!px-2 text-xs"
                      onClick={() => { if (br?.phone) window.location.href = `tel:${br.phone}`; else alert('مفيش رقم للبروكر ده'); }}>
                      <Phone size={14} />البروكر
                    </Btn>
                    <Btn tone="light" className="!px-2 text-xs" onClick={() => renotifyOwner(v)}>سجّلي تبليغ</Btn>
                  </div>
                  {esc.revealed && (
                    <div className="grid grid-cols-2 gap-2">
                      <Btn tone="green" className="!px-2 text-xs" onClick={async () => { const ph = await phoneOf(v); if (ph) window.open(wa(ph, `أهلاً، في معاينة على شقتك ${v.propertyCode} ${v.scheduledText}. ينفع؟ — سارة · السبع للعقارات`)); else alert('مفيش رقم مالك متسجل للوحدة دي'); }}>واتساب المالك</Btn>
                      <Btn tone="blue" className="!px-2 text-xs" onClick={async () => { const ph = await phoneOf(v); if (ph) window.location.href = `tel:${ph}`; else alert('مفيش رقم مالك متسجل'); }}><Phone size={14} />اتصال بالمالك</Btn>
                    </div>
                  )}
                </>
              )}

              {v.ownerStatus === 'pending' && !v.brokerId && (
                <div className="grid grid-cols-3 gap-2">
                  <Btn className="!px-2 text-xs" onClick={() => renotifyOwner(v)}>بلّغه تاني</Btn>
                  <Btn tone="green" className="!px-2 text-xs" onClick={async () => { const ph = await phoneOf(v); if (ph) window.open(wa(ph, `أهلاً، في معاينة على شقتك ${v.propertyCode} ${v.scheduledText}. أكّدها من بوابة الملاك على elsab3.com أو رد هنا. — سارة · السبع للعقارات`)); else alert('مفيش رقم مالك متسجل للوحدة دي'); }}>واتساب</Btn>
                  <Btn tone="blue" className="!px-2 text-xs" onClick={async () => { const ph = await phoneOf(v); if (ph) window.location.href = `tel:${ph}`; else alert('مفيش رقم مالك متسجل'); }}><Phone size={14} />اتصال</Btn>
                </div>
              )}
              {(v.ownerStatus === 'confirmed' || v.brokerStatus === 'confirmed') && (
                <div className="grid grid-cols-2 gap-2">
                  <Btn tone="gold" onClick={() => onSendToAgent(v.propertyCode, v.brokerConfirmedTime || v.scheduledText, v.scheduledAt)}><Send size={14} />ابعت للمندوب</Btn>
                  <Btn tone="light" onClick={() => setViewingStatus(v.id, 'done')}>اتعاينت</Btn>
                </div>
              )}
              {v.ownerStatus === 'reschedule' && <RescheduleActions v={v} byName={byName} />}
              {isAdmin && !v.leadId && v.ownerStatus !== 'reschedule' && (
                <button onClick={() => { if (window.confirm(`تمسح معاينة ${v.propertyCode} نهائياً؟`)) deleteUnitViewing(v.id); }}
                  className="self-start text-xs font-bold text-[#C2412D]">حذف المعاينة</button>
              )}
              {isAdmin && v.leadId && v.ownerStatus !== 'canceled' && v.ownerStatus !== 'reschedule' && (
                <button onClick={() => { const r = window.prompt('سبب الإلغاء؟ (هيتسجل في رحلة العميل)'); if (r && r.trim()) cancelViewing(v.id, r.trim()); }}
                  className="self-start text-xs font-bold text-[#C2412D]">إلغاء المعاينة بسبب</button>
              )}
            </Card>
          );
        })}
      </div>
    </div>
  );
};

/* أداء البروكرز — كله محسوب من المعاينات نفسها، مفيش رقم محفوظ على جنب.
   ده اللي بيخلي "البروكر ده بيكسبني ولا بيضيّعني؟" سؤال بإجابة، مش بإحساس. */
const BrokerScoreCard: React.FC<{ viewings: UnitViewing[]; brokers: Record<string, { name: string; phone: string } | null> }> = ({ viewings, brokers }) => {
  const rows = useMemo(() => {
    const by: Record<string, { total: number; confirmed: number; missed: number }> = {};
    viewings.filter((v) => v.brokerId).forEach((v) => {
      const k = v.brokerId!;
      const r = by[k] || { total: 0, confirmed: 0, missed: 0 };
      r.total += 1;
      if (v.brokerStatus === 'confirmed') r.confirmed += 1;
      if (v.brokerMissed) r.missed += 1;
      by[k] = r;
    });
    return Object.entries(by).sort((a, b) => b[1].missed - a[1].missed || b[1].total - a[1].total);
  }, [viewings]);

  if (!rows.length) return null;
  return (
    <Card>
      <p className="font-bold">أداء البروكرز</p>
      <p className="text-xs text-[#6B665C]">"فاتت عليه" = عدّى ٤٥ دقيقة من غير ما يأكّد، وسارة اضطرت تكلّم المالك بنفسها.</p>
      {rows.map(([bid, r]) => {
        const rate = r.total ? Math.round((r.confirmed / r.total) * 100) : 0;
        return (
          <div key={bid} className="border-t border-[#F0ECE4] pt-2 flex flex-wrap justify-between items-center gap-2">
            <span className="font-bold text-sm">{brokers[bid]?.name || bid}</span>
            <span className="text-xs text-[#6B665C]">
              {r.total} طلب · أكّد {r.confirmed} ({rate}%)
              {r.missed > 0 && <b className="text-[#C2412D]"> · فاتت عليه {r.missed}</b>}
            </span>
          </div>
        );
      })}
    </Card>
  );
};

// ---------------- المندوبين والمشاوير ----------------
const AgentsTab: React.FC<{ agents: FieldAgent[]; trips: FieldTrip[]; fbs: FieldFeedback[]; viewings: UnitViewing[]; properties: Property[]; isAdmin: boolean; seed?: TripSeed | null }> = ({ agents, trips, fbs, viewings, properties, isAdmin, seed }) => {
  /* السيلز صاحب العميل لكل كود — عشان الفيدباك يرجعله هو.
     من غير ده المشوار اللي بيتعمل بالأكواد على طول كان الفيدباك
     بتاعه مالوش سيلز، فمش بيوصل لحد. */
  const [sales, setSales] = useState<SalesAgent[]>([]);
  useEffect(() => subscribeToSalesAgents((l) => setSales(l.filter((a) => a.isActive !== false))), []);
  const [salesFor, setSalesFor] = useState<Record<string, { id: string; name: string }>>({});
  /* المشوار لعميل واحد — الفيدباك بيتجمّع عليه */
  const [clientName, setClientName] = useState('');
  const [clientPhone, setClientPhone] = useState('');
  const [leadId, setLeadId] = useState('');
  const [busyTrip, setBusyTrip] = useState('');
  const { next, last } = nextInLine(agents);
  const [agentId, setAgentId] = useState('');
  const [codes, setCodes] = useState<string[]>([]);
  const [codeInput, setCodeInput] = useState('');
  const [time, setTime] = useState<WhenValue | null>(null);
  const [edit, setEdit] = useState<Partial<FieldAgent> | null>(null);
  const confirmed = viewings.filter((v) => v.ownerStatus === 'confirmed' || v.brokerStatus === 'confirmed');
  useEffect(() => {
    if (!seed) return;
    setCodes((c) => (c.includes(seed.code) ? c : [...c, seed.code]));
    if (seed.salesAgentId) setSalesFor((m) => ({ ...m, [seed.code]: { id: seed.salesAgentId!, name: seed.salesAgentName || '' } }));
    if (seed.clientName) setClientName(seed.clientName);
    if (seed.clientPhone) setClientPhone(seed.clientPhone);
    if (seed.leadId) setLeadId(seed.leadId);
    if (seed.at) setTime({ at: seed.at, label: formatWhen(seed.at) });
    else if (seed.label) setTime({ at: Date.now(), label: seed.label });
  }, [seed?.code, seed?.n]);
  const chosen = agents.find((a) => a.id === (agentId || next?.id));
  const units: TripUnit[] = useMemo(() => codes.map((c) => properties.find((p) => p.code === c)).filter(Boolean).map((p) => ({
    propertyId: p!.id, code: p!.code, title: p!.title, link: `${window.location.origin}/?property=${p!.code}`, location: mapLink(p!), brokerId: p!.brokerId,
    salesAgentId: salesFor[p!.code]?.id || confirmed.find((v) => v.propertyCode === p!.code)?.salesAgentId,
    salesAgentName: salesFor[p!.code]?.name || confirmed.find((v) => v.propertyCode === p!.code)?.salesAgentName,
  })), [codes, properties, confirmed, salesFor]);
  const add = (c: string) => { const k = c.trim().toUpperCase(); if (properties.some((p) => p.code.toUpperCase() === k) && !codes.includes(k)) setCodes((x) => [...x, properties.find((p) => p.code.toUpperCase() === k)!.code]); setCodeInput(''); };
  const message = (a: FieldAgent) => `أهلاً ${a.name}، عندك معاينة ${time?.label || ''}\nالعميل: ${clientName.trim()} · ${clientPhone.trim()}\n\n` + units.map((u, i) => `${i + 1}) كود ${u.code}\nالشقة: ${u.link}\nاللوكيشن: ${u.location}`).join('\n\n') + `\n\n— سارة · السبع للعقارات`;

  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Card tone="dark" className="lg:col-span-3">
        <div className="grid grid-cols-2 gap-4">
          <div><p className="text-xs text-[#D9B864]">عليه الدور</p><p className="text-2xl font-bold">{next?.name || '—'}</p></div>
          <div><p className="text-xs text-[#CFCBC2]">آخر واحد طلع</p><p className="text-xl font-bold text-[#CFCBC2]">{last ? `${last.name} · ${since(last.lastAssignedAt)}` : '—'}</p></div>
        </div>
      </Card>

      <Card className="lg:col-span-2">
        <p className="font-bold text-lg">مشوار معاينة جديد</p>
        <div className="grid grid-cols-2 gap-2">
          <input value={clientName} onChange={(e) => setClientName(e.target.value)} placeholder="اسم العميل" className={input} />
          <input value={clientPhone} onChange={(e) => setClientPhone(e.target.value)} placeholder="رقم العميل" dir="ltr" className={`${input} font-mono`} />
        </div>
        {confirmed.length > 0 && (
          <div className="flex flex-wrap gap-2">
            <span className="text-xs text-[#6B665C] w-full">معاينات متأكدة:</span>
            {confirmed.map((v) => <button key={v.id} onClick={() => { add(v.propertyCode); if (!clientName && v.leadName) setClientName(v.leadName); if (v.salesAgentId) setSalesFor((m) => ({ ...m, [v.propertyCode]: { id: v.salesAgentId!, name: v.salesAgentName || '' } })); if (!time && v.scheduledAt) setTime({ at: v.scheduledAt, label: formatWhen(v.scheduledAt) }); }} className={`px-3 py-1.5 rounded-full text-xs font-semibold ${codes.includes(v.propertyCode) ? 'bg-[#141414] text-white' : 'bg-[#EEF5F0] text-[#1E7A45]'}`}>{v.propertyCode} · {v.brokerConfirmedTime || v.scheduledText}</button>)}
          </div>
        )}
        <div className="flex gap-2"><input value={codeInput} onChange={(e) => setCodeInput(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add(codeInput)} placeholder="ضيف كود شقة" dir="ltr" className={`${input} font-mono`} list="codes2" /><Btn onClick={() => add(codeInput)}><Plus size={16} /></Btn></div>
        <datalist id="codes2">{properties.map((x) => <option key={x.id} value={x.code} />)}</datalist>
        {units.length > 0 && (
          <div className="space-y-2">
            {units.map((u) => (
              <div key={u.code} className="flex items-center gap-2 flex-wrap">
                <button onClick={() => setCodes((x) => x.filter((c) => c !== u.code))} className="px-3 py-1.5 rounded-full text-xs font-semibold bg-[#141414] text-white shrink-0">{u.code} ✕</button>
                <select value={u.salesAgentId || ''} onChange={(e) => { const a = sales.find((x) => x.id === e.target.value); setSalesFor((m) => ({ ...m, [u.code]: a ? { id: a.id, name: a.name } : { id: '', name: '' } })); }}
                  className={`flex-1 min-w-[140px] rounded-xl border p-2 text-xs ${u.salesAgentId ? 'bg-white border-[#ECE8DF]' : 'bg-[#FBEDEA] border-[#E9B8AE]'}`}>
                  <option value="">السيلز صاحب العميل؟ (الفيدباك يروحله)</option>
                  {sales.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
              </div>
            ))}
          </div>
        )}
        <WhenPicker value={time} onChange={setTime} quick={false} label="ميعاد المشوار" />
        <p className="text-sm font-bold">مين هيطلع؟</p>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          {agents.filter((a) => a.active !== false).map((a) => (
            <button key={a.id} onClick={() => setAgentId(a.id)} className={`rounded-xl p-3 text-right border ${chosen?.id === a.id ? 'bg-[#141414] text-white border-[#141414]' : 'bg-white border-[#ECE8DF]'}`}>
              <p className="font-bold text-sm">{a.name}{a.id === next?.id ? ' ★' : ''}</p>
              <p className="text-[11px] opacity-70">{a.id === next?.id ? 'عليه الدور' : a.lastAssignedAt ? `طلع من ${since(a.lastAssignedAt)}` : 'لسه ماطلعش'}</p>
            </button>
          ))}
        </div>
        {(!clientName.trim() || clientPhone.replace(/\D/g, '').length < 10) && units.length > 0 && <p className="text-xs font-bold text-[#C2412D]">اكتبي اسم العميل ورقمه — الفيدباك بيتجمّع عليه</p>}
        <Btn tone="green" disabled={!chosen || !units.length || !time || !clientName.trim() || clientPhone.replace(/\D/g, '').length < 10} onClick={async () => {
          const a = chosen!; const txt = message(a);
          try {
            await createTrip(a, units, time!.label, confirmed.filter((v) => codes.includes(v.propertyCode)).map((v) => v.id), { name: clientName.trim(), phone: clientPhone.trim(), leadId });
          } catch (e: any) { alert(`المشوار ماتحفظش — ${e?.code === 'permission-denied' ? 'الصلاحيات رافضة' : 'جرّبي تاني'}`); return; }
          window.open(wa(a.phone, txt)); setCodes([]); setTime(null); setAgentId(''); setSalesFor({}); setClientName(''); setClientPhone(''); setLeadId('');
        }}><Send size={16} />ابعت لـ {chosen?.name || '...'} على واتساب</Btn>
      </Card>

      <Card className="content-start">
        <div className="flex justify-between items-center"><p className="font-bold">المندوبين</p>{isAdmin && <Btn tone="light" className="!py-2 text-xs" onClick={() => setEdit({ name: '', phone: '', active: true })}><Plus size={14} />إضافة</Btn>}</div>
        {agents.map((a) => (
          <div key={a.id} className="border-t border-[#F0ECE4] pt-2 flex justify-between items-center gap-2">
            <div><p className="font-bold text-sm">{a.name} {a.active === false && <Chip tone="grey">موقوف</Chip>}</p><p className="text-xs text-[#6B665C]">{a.viewingsCount || 0} معاينة · {a.feedbackCount || 0} فيدباك</p></div>
            {isAdmin && <button onClick={() => setEdit(a)} className="text-xs font-bold text-[#A07A26]">تعديل</button>}
          </div>
        ))}
        {edit && (
          <div className="border-t border-[#F0ECE4] pt-3 space-y-2">
            <input value={edit.name || ''} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder="الاسم" className={input} />
            <input value={edit.phone || ''} onChange={(e) => setEdit({ ...edit, phone: e.target.value })} placeholder="الموبايل" dir="ltr" className={input} />
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={edit.active !== false} onChange={(e) => setEdit({ ...edit, active: e.target.checked })} />نشط</label>
            <div className="flex gap-2"><Btn className="flex-1" disabled={!edit.name || !edit.phone} onClick={async () => { await saveFieldAgent(edit as any); setEdit(null); }}>حفظ</Btn><Btn tone="light" onClick={() => setEdit(null)}>إلغاء</Btn></div>
          </div>
        )}
      </Card>

      <Card className="lg:col-span-3">
        <p className="font-bold">المعاينات وفيدباكها</p>
        <p className="text-xs text-[#6B665C]">أكّدي إن المعاينة اتعملت ← ابعتي لينك الفيدباك للمندوب ← الفيدباك بيوصل تبويب «الفيدباك» تراجعيه وتبعتيه للسيلز.</p>
        {trips.slice(0, 20).map((t) => {
          const mine = fbs.filter((f) => f.tripId === t.id);
          const done = t.status === 'done';
          return (
            <div key={t.id} className="border-t border-[#F0ECE4] pt-2 space-y-1.5">
              <div className="flex flex-wrap justify-between items-center gap-2">
                <p className="font-bold text-sm">
                  {t.clientName || 'عميل من غير اسم'}{t.clientPhone ? ` · ${t.clientPhone}` : ''} · {t.agentName} · {t.timeText}{done ? ' · ✓ اتعملت' : ''}
                  {!t.clientName && (
                    <button onClick={async () => {
                      const n = (window.prompt('اسم العميل اللي طلع المشوار ده؟') || '').trim(); if (!n) return;
                      const ph = (window.prompt('رقمه؟ (اختياري)') || '').trim();
                      try { await setTripClient(t.id, n, ph, mine.map((x) => x.id)); }
                      catch (e: any) { alert(`ماتحفظش — ${String(e?.code || '').includes('permission') ? 'الصلاحيات رافضة' : 'جرّبي تاني'}`); }
                    }} className="mr-2 text-xs font-bold text-[#A07A26] underline">اكتبي اسم العميل</button>
                  )}
                </p>
                {done ? (
                  <a href={wa(t.agentPhone, `${t.agentName}، بعد المعاينة ابعت رأي العميل من هنا (تكتب أو تسجل فويس):\n${window.location.origin}/?fb=${t.id}`)} target="_blank" rel="noopener noreferrer" className="px-3 py-2 rounded-xl bg-[#1E7A45] text-white text-xs font-bold">ابعت لينك الفيدباك</a>
                ) : (
                  <button disabled={busyTrip === t.id} onClick={async () => {
                    if (!window.confirm(`المعاينة (${t.units.map((u) => u.code).join('، ')}) اتعملت فعلاً؟`)) return;
                    setBusyTrip(t.id);
                    try { await markTripDone(t.id); }
                    catch (e: any) { alert(`ماتحفظش — ${e?.code === 'permission-denied' ? 'الصلاحيات رافضة' : 'جرّبي تاني'}`); }
                    finally { setBusyTrip(''); }
                  }} className="px-3 py-2 rounded-xl bg-[#141414] text-white text-xs font-bold disabled:opacity-50">المعاينة اتعملت ✓</button>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {t.units.map((u) => {
                  const f = mine.find((x) => x.code === u.code);
                  const st = !f ? (done ? 'مستني الفيدباك' : 'لسه') : f.stage === 'submitted' ? 'وصل · راجعيه' : f.stage === 'sara_confirmed' ? 'اتبعت للسيلز' : f.stage === 'sales_confirmed' ? 'اتنشر للمالك' : 'اترفض';
                  const tone = !f ? 'grey' : f.stage === 'submitted' ? 'gold' : f.stage === 'rejected' ? 'red' : 'green';
                  return <Chip key={u.code} tone={tone as any}>{u.code} · {u.salesAgentName || 'من غير سيلز'} · {st}</Chip>;
                })}
              </div>
            </div>
          );
        })}
        {!trips.length && <p className="text-sm text-[#6B665C]">مفيش مشاوير لسه</p>}
      </Card>
    </div>
  );
};

// ---------------- الفيدباك ----------------
const FeedbackTab: React.FC<{ fbs: FieldFeedback[]; trips: FieldTrip[]; agents: FieldAgent[]; isAdmin: boolean }> = ({ fbs, trips, agents, isAdmin }) => {
  const [txt, setTxt] = useState<Record<string, string>>({});
  /* اللي ظاهر للمالك فعلاً — الإدارة بتقدر تشيل منه */
  const [published, setPublished] = useState<OwnerFeedback[]>([]);
  useEffect(() => (isAdmin ? subscribeAllOwnerFeedback(setPublished) : undefined), [isAdmin]);
  const [busy, setBusy] = useState('');
  const groups: [string, FieldFeedback[]][] = [
    ['وصل من المندوب · راجعيه', fbs.filter((f) => f.stage === 'submitted')],
    ['اترفض · مستني المندوب يبعته تاني', fbs.filter((f) => f.stage === 'rejected')],
    ['مستني تأكيد السيلز', fbs.filter((f) => f.stage === 'sara_confirmed')],
    ['اتنشر للمالك', fbs.filter((f) => f.stage === 'sales_confirmed').slice(0, 10)],
  ];
  const fail = (e: any) => alert(`ماتمّش — ${String(e?.code || '').includes('permission') ? 'الصلاحيات رافضة' : 'جرّبي تاني'}`);
  const linkFor = (f: FieldFeedback) => `${window.location.origin}/?fb=${f.tripId}`;

  /* الرفض بيرجّع الكود للمندوب في نفس اللينك ومعاه السبب،
     وبيفتح واتساب برسالة جاهزة ليه */
  const reject = async (f: FieldFeedback) => {
    const reason = (window.prompt(`ليه بترفضي فيدباك ${f.code}؟ (المندوب هيشوف السبب)`, 'الفويس مش واضح — سجّله تاني') || '').trim();
    if (!reason) return;
    setBusy(f.id);
    try {
      await rejectFeedback(f, reason);
      const t = trips.find((x) => x.id === f.tripId);
      if (t?.agentPhone) window.open(wa(t.agentPhone, `${f.agentName}، رأي العميل في ${f.code} محتاج يتبعت تاني: ${reason}\nمن نفس اللينك:\n${linkFor(f)}`), '_blank');
    } catch (e) { fail(e); } finally { setBusy(''); }
  };
  const remove = async (f: FieldFeedback) => {
    if (!window.confirm(`تمسحي فيدباك ${f.code} (${f.agentName}) نهائياً؟${f.stage === 'sales_confirmed' ? ' هيتشال من عند المالك كمان.' : ''}`)) return;
    setBusy(f.id);
    try { await deleteFeedback(f); } catch (e) { fail(e); } finally { setBusy(''); }
  };

  return (
    <div className="space-y-6">
      {groups.every(([, l]) => !l.length) && (
        <p className="text-center text-sm text-[#6F695D] py-14">مفيش فيدباك لسه — أول ما مندوب يبعت رأي عميل هيظهر هنا</p>
      )}
      {groups.filter(([, l]) => l.length).map(([title, list], gi) => (
        <div key={title} className="space-y-3">
          <div className="flex items-center gap-2">
            <span className={`w-2 h-2 rounded-full ${gi === 0 && list === groups[0][1] ? 'bg-[#D3262B]' : title.startsWith('اترفض') ? 'bg-[#E9B949]' : title.startsWith('مستني') ? 'bg-[#1F4E9C]' : 'bg-[#22483A]'}`} />
            <p className="font-readex font-semibold text-[16px]">{title}</p>
            <span className="h-6 min-w-6 px-2 rounded-full bg-[#17150F] text-[#F5F0E6] text-[11px] font-bold inline-flex items-center justify-center">{list.length}</span>
          </div>
          {groupFeedback(list, trips).map((g) => (
            <div key={g.key} className="rounded-[28px] border border-[#E7DFCF] bg-[#FFFDF8] p-3 space-y-3">
              <div className="flex items-center gap-3 px-1 pt-1">
                <span className="w-11 h-11 shrink-0 rounded-2xl bg-[#E9B949] text-[#17150F] flex items-center justify-center font-readex font-bold">{(g.client ? groupTitle(g) : '؟').charAt(0)}</span>
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-[15.5px] truncate">{groupTitle(g)}</p>
                  <p className="text-[11.5px] text-[#6F695D] truncate">{[g.phone, g.salesName ? `السيلز ${g.salesName}` : '', g.client ? `المندوب ${g.agentName}` : '', g.client ? g.time : ''].filter(Boolean).join(' · ')}</p>
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5 px-1">{g.items.map((x) => <span key={x.id} className="font-mono text-[11.5px] font-bold px-2.5 py-1 rounded-lg bg-[#F1EADC]">{x.code}</span>)}</div>
              <div className="grid gap-3 lg:grid-cols-2">
                {g.items.map((f) => (
                  <Card key={f.id}>
                    <div className="flex justify-between items-center gap-2"><span className="font-bold"><span className="font-mono">{f.code}</span> · {f.agentName}</span><Stars n={f.rating || 0} /></div>
                    <p className={`text-xs font-bold ${f.salesAgentName ? 'text-[#6B665C]' : 'text-[#C2412D]'}`}>
                      {f.salesAgentName ? `السيلز: ${f.salesAgentName}` : 'من غير سيلز — التأكيد مش هيوصل لحد'}
                    </p>
                    {f.voiceUrl && <Voice src={f.voiceUrl} />}
                    {f.stage === 'submitted'
                      ? <textarea rows={3} className={input} value={txt[f.id] ?? f.text} onChange={(e) => setTxt((s) => ({ ...s, [f.id]: e.target.value }))} placeholder="اكتبي الفيدباك من الفويس" />
                      : <p className="text-[14.5px] leading-7 bg-[#FBF7EE] rounded-[18px] rounded-tr-md px-4 py-3">{f.text}</p>}
                    {f.stage === 'rejected' && f.rejectReason && <p className="text-xs font-bold text-[#C2412D]">سبب الرفض: {f.rejectReason}</p>}
                    <div className="flex flex-wrap gap-1.5">{(f.positives || []).map((x) => <Chip key={x} tone="green">+ {x}</Chip>)}{(f.negatives || []).map((x) => <Chip key={x} tone="red">− {x}</Chip>)}</div>
                    {f.stage === 'submitted' && (
                      <div className="grid grid-cols-2 gap-2">
                        <Btn tone="green" disabled={busy === f.id} onClick={async () => { setBusy(f.id); try { await saraConfirmFeedback(f, { text: (txt[f.id] ?? f.text).trim() }); } catch (e) { fail(e); } finally { setBusy(''); } }}>تأكيد وابعت للسيلز</Btn>
                        <Btn tone="danger" disabled={busy === f.id} onClick={() => reject(f)}>رفض · يرجع للمندوب</Btn>
                      </div>
                    )}
                    {f.stage === 'rejected' && (() => {
                      const t = trips.find((x) => x.id === f.tripId);
                      return t?.agentPhone ? (
                        <a href={wa(t.agentPhone, `${f.agentName}، مستنيين رأي العميل في ${f.code} تاني${f.rejectReason ? `: ${f.rejectReason}` : ''}\n${linkFor(f)}`)} target="_blank" rel="noopener noreferrer"
                          className="min-h-[48px] flex items-center justify-center rounded-[16px] bg-[#22483A] text-white text-[13.5px] font-bold">فكّري المندوب على واتساب</a>
                      ) : null;
                    })()}
                    {f.stage === 'sara_confirmed' && (
                      <p className="text-xs text-[#6B665C]">مستني {f.salesAgentName || 'السيلز'} يأكده من «فيدباك المعاينات» عنده — بعدها بيظهر للمالك.</p>
                    )}
                    {f.stage === 'sara_confirmed' && isAdmin && (
                      <Btn tone="green" disabled={busy === f.id} onClick={async () => { setBusy(f.id); try { await salesConfirmFeedback(f, agents); } catch (e) { fail(e); } finally { setBusy(''); } }}>انشره للمالك على طول (إدارة)</Btn>
                    )}
                    <button disabled={busy === f.id} onClick={() => remove(f)} className="self-start text-xs font-bold text-[#C2412D] disabled:opacity-50">مسح الفيدباك</button>
                  </Card>
                ))}
              </div>
            </div>
          ))}
        </div>
      ))}

      {isAdmin && (
        <div className="space-y-3">
          <p className="font-bold">ظاهر عند الملاك والأونر دلوقتي ({published.length})</p>
          <p className="text-xs text-[#6B665C]">ده اللي المالك والأونر شايفينه. المسح من هنا بيشيله من عندهم.</p>
          <div className="grid gap-3 lg:grid-cols-2">
            {published.map((o) => (
              <Card key={o.id}>
                <div className="flex justify-between items-center gap-2"><span className="font-bold"><span className="font-mono">{o.propertyCode}</span> · {o.date}</span><Stars n={o.rating || 0} /></div>
                <p className="leading-7 text-sm">"{o.summary}"</p>
                <button disabled={busy === o.id} onClick={async () => {
                  if (!window.confirm(`تشيلي فيدباك ${o.propertyCode} من عند المالك والأونر؟`)) return;
                  setBusy(o.id);
                  try { await deleteOwnerFeedback(o.id); } catch (e) { fail(e); } finally { setBusy(''); }
                }} className="self-start text-xs font-bold text-[#C2412D] disabled:opacity-50">شيله من عند المالك</button>
              </Card>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

// ---------------- التعديلات ----------------
const ChangesTab: React.FC<{ changes: ChangeRequest[] }> = ({ changes }) => {
  const pend = changes.filter((c) => c.status === 'pending');
  return (
    <div className="grid gap-3 lg:grid-cols-2">
      {!pend.length && <p className="lg:col-span-2 text-center text-sm text-[#6B665C] py-10">مفيش طلبات تعديل</p>}
      {pend.map((c) => (
        <Card key={c.id} tone="gold">
          <div className="flex justify-between"><span className="font-bold">{c.propertyCode} · {c.type === 'price' ? 'تغيير سعر' : c.type === 'photos' ? 'صور جديدة' : c.type === 'pause' ? 'إيقاف المعاينات' : 'تشغيل المعاينات'}</span><Chip tone="gold">{c.requesterRole === 'broker' ? 'بروكر' : 'مالك'} · {since(c.createdAt)}</Chip></div>
          {c.type === 'price' && <div className="flex justify-between items-baseline"><span className="line-through text-[#8C877D]">{fmt(c.oldPrice)}</span><span className="text-xl font-bold">{fmt(c.newPrice)} ج.م</span></div>}
          {c.type === 'photos' && <div className="flex gap-2 flex-wrap">{(c.images || []).map((u) => <img loading="lazy" decoding="async" key={u} src={u} alt="" className="w-16 h-16 rounded-lg object-cover" />)}</div>}
          <div className="grid grid-cols-2 gap-2"><Btn onClick={() => resolveChangeRequest(c, true)}>موافقة ونشر</Btn><Btn tone="danger" onClick={() => resolveChangeRequest(c, false)}>رفض</Btn></div>
        </Card>
      ))}
    </div>
  );
};

// ---------------- الشقق الجديدة: مراجعة قبل النشر ----------------
const UnitsTab: React.FC<{ submissions: OwnerSubmission[]; properties: Property[]; byName: string; onApprove: (s: OwnerSubmission) => void; onReject: (id: string) => void; onUpdateSubmission?: (s: OwnerSubmission) => void }> = ({ submissions, properties, byName, onApprove, onReject, onUpdateSubmission }) => {
  const [open, setOpen] = useState<OwnerSubmission | null>(null);
  const pend = submissions.filter((s) => s.status === 'pending');
  return (
    <div className="grid gap-3 lg:grid-cols-2">
      {!pend.length && <p className="lg:col-span-2 text-center text-sm text-[#6B665C] py-10">مفيش شقق جديدة</p>}
      {pend.map((s) => {
        const q = (s as any).qualityCheck;
        return (
          <Card key={s.id}>
            <div className="flex justify-between items-center gap-2">
              <span className="font-bold">{s.area} م² · {s.neighborhood}</span>
              <Chip tone={(s as any).brokerId ? ('blue' as any) : 'gold'}>{(s as any).brokerId ? `بروكر: ${(s as any).brokerId}` : 'من مالك'}</Chip>
            </div>
            <p className="text-sm">{fmt(s.askingPrice)} ج.م · {(s as any).brokerId ? 'بعتها البروكر' : 'المالك'}: {s.ownerName}</p>
            {s.referredBy && <p className="text-xs text-[#A07A26] font-bold">جات من لينك: {s.referredBy}</p>}
            {s.images?.length > 0 && <div className="flex gap-2 overflow-x-auto">{s.images.slice(0, 5).map((u) => <img loading="lazy" decoding="async" key={u} src={u} alt="" className="w-16 h-16 rounded-lg object-cover shrink-0" />)}</div>}
            {q ? <Chip tone="green">اتأكد مع المالك · {q.by}{q.accountDelivered ? ' · الحساب اتسلّم' : ''}</Chip> : <Chip tone="red">لسه محتاجة مراجعة جودة</Chip>}
            <div className="grid grid-cols-3 gap-2">
              <Btn onClick={() => setOpen(s)} className="text-xs !px-2">راجع وانشر</Btn>
              <a href={`tel:${s.phone}`} className="min-h-[48px] rounded-[16px] bg-[#F1EADC] text-[13.5px] font-bold flex items-center justify-center">اتصال</a>
              <Btn tone="danger" onClick={() => onReject(s.id)} className="text-xs !px-2">رفض</Btn>
            </div>
          </Card>
        );
      })}
      {open && <ReviewModal sub={open} properties={properties} byName={byName} onClose={() => setOpen(null)} onApprove={onApprove} onUpdateSubmission={onUpdateSubmission} />}
    </div>
  );
};

/* شاشة المراجعة: تعديل كل البيانات، كتابة الكود بإيدك، شيل الصور الوحشة، وتأكيد الجودة */
const ReviewModal: React.FC<{ sub: OwnerSubmission; properties: Property[]; byName: string; onClose: () => void; onApprove: (s: OwnerSubmission) => void; onUpdateSubmission?: (s: OwnerSubmission) => void }> = ({ sub, properties, byName, onClose, onApprove, onUpdateSubmission }) => {
  const isBrokerUnit = !!(sub as any).brokerId;
  /* كود مقترح ثابت.
     وحدة البروكر بتاخد BR-00n عشان أول ما تشوف الكود تعرف إنها وحدة بروكر —
     الرقم بيكمّل على آخر BR موجود. الباقي بياخد H + آخر ٤ أرقام من رقم الطلب. */
  const suggestedCode = React.useMemo(() => {
    if (isBrokerUnit) {
      const used = properties
        .map((p) => /^BR-(\d+)$/i.exec(String(p.code || '').trim().toUpperCase()))
        .map((m) => (m ? Number(m[1]) : 0));
      const next = (used.length ? Math.max(...used) : 0) + 1;
      return `BR-${String(next).padStart(3, '0')}`;
    }
    const digits = String(sub.id || '').replace(/\D/g, '');
    const tail = digits.slice(-4).padStart(4, '0');
    return `H${tail}`;
  }, [sub.id, isBrokerUnit, properties]);
  const [d, setD] = useState<any>({ ...sub, code: (sub as any).code || suggestedCode });
  const [busy, setBusy] = useState(false);
  const q = d.qualityCheck;
  const inp = 'w-full rounded-xl bg-[#F6F4EF] border border-[#E4DFD4] p-3 text-sm';
  const save = (extra: any = {}) => { const n = { ...d, ...extra }; setD(n); onUpdateSubmission?.(n); return n; };

  return (
    <div className="fixed inset-0 z-[80] bg-black/60 flex items-end sm:items-center justify-center" dir="rtl">
      <div className="bg-[#F6F4EF] w-full sm:max-w-2xl max-h-[92dvh] rounded-t-3xl sm:rounded-3xl flex flex-col">
        <header className="bg-[#141414] text-white px-5 py-4 flex justify-between items-center rounded-t-3xl">
          <div><p className="font-bold">مراجعة الشقة قبل النشر</p><p className="text-xs text-[#CFCBC2]">{sub.ownerName} · {sub.phone}</p></div>
          <button onClick={onClose} aria-label="إغلاق" className="p-2 rounded-xl hover:bg-white/10">✕</button>
        </header>

        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          <Card tone={q ? undefined : 'gold'}>
            <p className="font-bold text-sm">1. مراجعة الجودة مع المالك</p>
            {q ? (
              <p className="text-sm text-[#1E7A45] font-bold">✓ اتأكد مع المالك بواسطة {q.by}{q.accountDelivered ? ' · والحساب اتسلّم له' : ''}</p>
            ) : (
              <>
                <p className="text-xs text-[#6B665C] leading-6">كلّم المالك، أكّد البيانات والسعر، وسلّمه الإيميل والباسورد بتاع بوابته.</p>
                <div className="grid sm:grid-cols-2 gap-2">
                  <a href={`tel:${sub.phone}`} className="py-3 rounded-xl bg-[#1F4E9C] text-white text-center text-sm font-bold">اتصل بالمالك</a>
                  <Btn tone="green" onClick={() => save({ qualityCheck: { by: byName, at: Date.now(), accountDelivered: true } })}>اتأكد وسلّمت الحساب</Btn>
                </div>
              </>
            )}
          </Card>

          {/* هل الشقة دي عندنا قبل كده؟ — بيتحسب من المواصفات والصور */}
          <SimilarUnitsWarning
            properties={properties}
            images={d.images || []}
            sub={{
              neighborhood: d.neighborhood,
              area: Number(d.area) || 0,
              price: Number(d.askingPrice) || 0,
              bedrooms: Number(d.bedrooms) || 0,
              floor: d.floor,
            }}
          />

          <Card>
            <p className="font-bold text-sm">2. الكود والبيانات</p>
            <label className="text-xs font-bold space-y-1 block">كود الوحدة
              <input value={d.code} onChange={(e) => setD({ ...d, code: e.target.value.toUpperCase().replace(/\s+/g, '') })} dir="ltr" className={`${inp} font-mono`} />
              <span className="block text-[11px] font-normal text-[#6B665C]">
                {isBrokerUnit
                  ? 'دي وحدة بروكر — كودها بيبدأ بـ BR- عشان نعرفها من الكود على طول.'
                  : 'ده الكود اللي الشقة هتتنشر بيه على الموقع. غيّره زي ما تحب قبل النشر.'}
              </span>
            </label>
            <div className="grid sm:grid-cols-2 gap-2">
              <label className="text-xs font-bold space-y-1">السعر<input type="number" value={d.askingPrice} onChange={(e) => setD({ ...d, askingPrice: Number(e.target.value) })} className={inp} /></label>
              <label className="text-xs font-bold space-y-1">المساحة<input type="number" value={d.area} onChange={(e) => setD({ ...d, area: Number(e.target.value) })} className={inp} /></label>
              <label className="text-xs font-bold space-y-1">الغرف<input type="number" value={d.bedrooms || 3} onChange={(e) => setD({ ...d, bedrooms: Number(e.target.value) })} className={inp} /></label>
              <label className="text-xs font-bold space-y-1">الدور<input value={d.floor || ''} onChange={(e) => setD({ ...d, floor: e.target.value })} className={inp} /></label>
            </div>
            <label className="text-xs font-bold space-y-1 block">العنوان بالتفصيل<input value={d.exactLocation || ''} onChange={(e) => setD({ ...d, exactLocation: e.target.value })} className={inp} /></label>
            <label className="text-xs font-bold space-y-1 block">وصف الوحدة (اللي هيقراه الزائر)
              <textarea rows={4} value={d.description || d.notes || ''} onChange={(e) => setD({ ...d, description: e.target.value })} className={inp} />
            </label>
          </Card>

          <Card>
            <p className="font-bold text-sm">3. الصور ({(d.images || []).length})</p>
            <p className="text-xs text-[#6B665C]">دوس على أي صورة وحشة عشان تشيلها قبل النشر.</p>
            <div className="flex gap-2 flex-wrap">
              {(d.images || []).map((u: string) => (
                <button key={u} onClick={() => setD({ ...d, images: d.images.filter((x: string) => x !== u) })} className="relative">
                  <img loading="lazy" decoding="async" src={u} alt="" className="w-20 h-20 rounded-xl object-cover" />
                  <span className="absolute -top-1 -left-1 w-5 h-5 rounded-full bg-[#C2412D] text-white text-xs font-bold flex items-center justify-center">✕</span>
                </button>
              ))}
              {!(d.images || []).length && <span className="text-xs text-[#C2412D] font-bold">مفيش صور · انشرها كده ولا تستنى المالك يبعت؟</span>}
            </div>
          </Card>
        </div>

        <div className="p-4 border-t border-[#E4DFD4] grid grid-cols-2 gap-2" style={{ paddingBottom: 'calc(16px + env(safe-area-inset-bottom, 0px))' }}>
          <Btn tone="light" onClick={() => { save(); onClose(); }}>احفظ كمسودة</Btn>
          <Btn disabled={busy || !q || !d.code.trim()} onClick={() => { setBusy(true); onApprove(save()); onClose(); }}>انشر بكود {d.code}</Btn>
          {!q && <p className="col-span-2 text-[11px] text-[#C2412D] text-center">النشر مقفول لحد ما تتأكد مع المالك</p>}
        </div>
      </div>
    </div>
  );
};

// ---------------- شيت الملاك القدام: تصدير ثم استيراد بالإيميلات والباسووردات ----------------
const OwnersExcelTab: React.FC<{ properties: Property[] }> = ({ properties }) => {
  const [busy, setBusy] = useState('');
  const [log, setLog] = useState<string[]>([]);
  const genPass = () => `Sb${Math.random().toString(36).slice(2, 6)}${Math.floor(10 + Math.random() * 89)}`;

  const exportSheet = async () => {
    setBusy('جاري تجميع أرقام الملاك...');
    const rows: any[] = [];
    for (const p of properties) {
      const d = await fetchPropertyPrivateOwner(p.id).catch(() => null);
      rows.push({
        'كود الشقة': p.code, 'الحي': p.neighborhood, 'الشقة': p.title, 'السعر': p.price, 'المساحة': p.area,
        'اسم المالك': d?.ownerName || '', 'موبايل المالك': d?.ownerPhone || '',
        'الإيميل (اكتبه)': (p as any).ownerEmail || '', 'الباسوورد': genPass(), 'نسبة العمولة %': '', 'حالة الاتفاق': '', 'ملاحظات': '',
      });
    }
    const ws = XLSX.utils.json_to_sheet(rows);
    ws['!cols'] = [12, 14, 34, 12, 8, 20, 16, 28, 14, 14, 16, 30].map((w) => ({ wch: w }));
    (ws as any)['!views'] = [{ RTL: true }];
    const wb = XLSX.utils.book_new();
    wb.Workbook = { Views: [{ RTL: true }] } as any;
    XLSX.utils.book_append_sheet(wb, ws, 'الملاك');
    XLSX.writeFile(wb, `elsab3-owners-${new Date().toISOString().slice(0, 10)}.xlsx`);
    setBusy('');
  };

  const importSheet = async (file: File) => {
    setBusy('جاري عمل الحسابات...'); setLog([]);
    const wb = XLSX.read(await file.arrayBuffer());
    const rows: any[] = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]]);
    const byEmail: Record<string, { name: string; phone: string; pass: string; codes: string[]; commission: string }> = {};
    rows.forEach((r) => {
      const email = String(r['الإيميل (اكتبه)'] || '').trim().toLowerCase();
      if (!email || !email.includes('@')) return;
      const e = byEmail[email] || { name: String(r['اسم المالك'] || ''), phone: String(r['موبايل المالك'] || ''), pass: String(r['الباسوورد'] || genPass()), codes: [], commission: String(r['نسبة العمولة %'] || '') };
      e.codes.push(String(r['كود الشقة']).trim());
      byEmail[email] = e;
    });
    const out: string[] = [];
    for (const [email, e] of Object.entries(byEmail)) {
      try {
        await saveAccount({ email, role: 'owner', name: e.name, phone: e.phone, password: e.pass, propertyCodes: e.codes, commission: e.commission } as any);
        out.push(`✓ ${email} · ${e.codes.join('، ')}`);
      } catch (err: any) { out.push(`✗ ${email}: ${err?.message || 'خطأ'}`); }
      setLog([...out]);
    }
    setBusy(''); if (!out.length) setLog(['مفيش صفوف فيها إيميل']);
  };

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <p className="font-bold text-lg">1. نزّل شيت الملاك</p>
        <p className="text-sm text-[#6B665C] leading-7">كل شقة بكودها واسم المالك ورقمه، وباسوورد مقترح جاهز. املا الإيميل ونسبة العمولة بعد ما تتفق مع كل مالك.</p>
        <Btn onClick={exportSheet} disabled={!!busy}><FileSpreadsheet size={16} />{busy && busy.includes('تجميع') ? busy : `تنزيل الشيت (${properties.length} شقة)`}</Btn>
      </Card>
      <Card tone="alert">
        <p className="font-bold text-lg">تنضيف أرقام الملاك من المستندات العامة</p>
        <p className="text-sm text-[#6B665C] leading-7">
          الشقق القديمة لسه شايلة اسم المالك ورقمه على المستند العام اللي أي حد على النت بيقراه.
          الزرار ده بينقلهم للمستند المحمي وبيمسحهم من العام. محتاج يتعمل مرة واحدة بس.
        </p>
        <Btn tone="danger" disabled={!!busy} onClick={async () => {
          const dirty = properties.filter((p) => (p as any).ownerPhone || (p as any).ownerName);
          if (!dirty.length) { setLog(['مفيش شقة فيها رقم مكشوف — كله نضيف']); return; }
          if (!window.confirm(`${dirty.length} شقة فيها رقم مكشوف. ننقلهم للمستند المحمي؟`)) return;
          setBusy('بننقل الأرقام...'); const out: string[] = [];
          for (const p of dirty) {
            try {
              const name = String((p as any).ownerName || '').trim();
              const phone = String((p as any).ownerPhone || '').trim();
              if (phone) await savePropertyPrivateOwner(p.id, { ownerName: name, ownerPhone: phone, ...(p.brokerId ? { brokerId: p.brokerId } : {}) });
              await stripPublicOwnerContact(p.id);
              out.push(`✓ ${p.code}`);
            } catch (err: any) { out.push(`✗ ${p.code}: ${err?.message || 'خطأ'}`); }
            setLog([...out]);
          }
          setBusy('');
        }}>نضّف الأرقام المكشوفة</Btn>
        {busy && busy.includes('ننقل') && <p className="text-sm font-bold">{busy}</p>}
      </Card>
      <Card>
        <p className="font-bold text-lg">بصمات صور الشقق</p>
        <p className="text-sm text-[#6B665C] leading-7">
          عشان نكشف لو حد عرض شقة موجودة عندنا بصور مختلفة. بيتعمل مرة واحدة للشقق القديمة —
          الجديدة بتتحسب لوحدها وقت النشر. ممكن ياخد دقايق على حسب عدد الصور.
        </p>
        <Btn tone="light" disabled={!!busy} onClick={async () => {
          const need = properties.filter((p) => (p.images?.length || 0) > 0 && !(p as any).imageHashes?.length);
          if (!need.length) { setLog(['كل الشقق اللي ليها صور عندها بصمة خلاص']); return; }
          setBusy(`بيحسب 0 من ${need.length}...`); setLog([]);
          let ok = 0, fail = 0;
          for (let i = 0; i < need.length; i++) {
            const p = need[i];
            try {
              const hashes = await imageHashes(p.images || [], 3);
              if (hashes.length) { await savePropertyImageHashes(p.id, hashes); ok++; } else fail++;
            } catch { fail++; }
            setBusy(`بيحسب ${i + 1} من ${need.length}...`);
          }
          setBusy('');
          setLog([`✓ اتحسبت ${ok} شقة`, fail ? `✗ ${fail} شقة صورها مقدرتش تتقري (غالباً مشكلة في رابط الصورة)` : '']
            .filter(Boolean));
        }}>احسب البصمات الناقصة</Btn>
        {busy && busy.includes('بيحسب') && <p className="text-sm font-bold">{busy}</p>}
      </Card>
      <Card tone="gold">
        <p className="font-bold text-lg">2. ارفع الشيت بعد ما تملاه</p>
        <p className="text-sm text-[#6B665C] leading-7">كل صف فيه إيميل بيتعمله حساب مالك بالباسوورد اللي في الشيت، ووحداته بتترِبط بيه لوحدها.</p>
        <input type="file" accept=".xlsx,.xls" disabled={!!busy} onChange={(e) => e.target.files?.[0] && importSheet(e.target.files[0])} className="text-sm" />
        {busy && busy.includes('الحسابات') && <p className="text-sm font-bold">{busy}</p>}
        {log.length > 0 && <div className="max-h-64 overflow-y-auto text-xs space-y-1 font-mono" dir="ltr">{log.map((l, i) => <p key={i} style={{ textAlign: 'right' }}>{l}</p>)}</div>}
      </Card>
    </div>
  );
};
