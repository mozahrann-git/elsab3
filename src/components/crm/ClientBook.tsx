import React, { useEffect, useMemo, useState } from 'react';
import { Search, MessageCircle, ArrowUpLeft, X, Check } from 'lucide-react';
import { Lead, Property, SalesAgent } from '../../types';
import { WhenPicker, WhenValue } from '../common/WhenPicker';
import { waLink } from '../../utils/helpers';
import { readBrief } from '../../services/clientBrief';
import {
  bookOf, bookRequestOf, bookSectionOf, lastTouchAt, needsGreeting, newUnitMatches, recentUnits,
  greetText, unitText, approveBook, rejectBook, returnFromBook, markGreeted, unmarkGreeted, greetedToday, GREET_DAYS,
} from '../../services/clientBook';
import { CallNumber, subscribeBookNumbers, markNumberGreeted, logCall } from '../../services/dailyTasks';

/*
  📒 دفتر العملاء — اللي مالهمش خطوة دلوقتي.
  من غير كروت ولا مواعيد ولا أحمر. متابعتهم من نوع تاني:
  شقة جديدة تناسبه، أو رسالة الشهر. ولما يرد ← «نزّله متابعة» فيرجع كارت.
*/

const T = { ground: '#F5F0E6', surface: '#FFFDF8', ink: '#17150F', soft: '#6F695D', line: '#E7DFCF', gold: '#A07A26', blue: '#1F4E9C', green: '#1E7A45', red: '#C2412D' };
const D = 864e5;
const n = (x: number) => Math.round(x || 0).toLocaleString('en-US');
const m = (v: number) => (Math.round((v / 1e6) * 100) / 100).toLocaleString('en-US');
const since = (t: number) => {
  if (!t) return '';
  const d = Math.floor((Date.now() - t) / D);
  return d <= 0 ? 'النهارده' : d === 1 ? 'امبارح' : d < 30 ? `من ${d} يوم` : d < 60 ? 'من شهر' : `من ${Math.round(d / 30)} شهور`;
};

type Section = 'all' | 'mine' | 'lost' | 'calls' | 'greet' | 'match' | 'sent' | 'req';
interface Row {
  key: string; kind: 'lead' | 'num'; section: 'mine' | 'lost' | 'calls';
  name: string; phone: string; agentName: string; reason: string; last: number;
  lead?: Lead; num?: CallNumber; matches: Property[]; greet: boolean;
  sentToday: boolean;   // اتبعتله رسالة النهارده
}

export const ClientBook: React.FC<{
  leads: Lead[]; properties: Property[]; agents: SalesAgent[];
  isAdmin: boolean; actorName: string; agentId: string | null;
  onUpdateLead: (l: Lead) => void; onAddLead: (l: Lead) => void; onOpenLead: (l: Lead) => void;
}> = ({ leads, properties, agents, isAdmin, actorName, agentId, onUpdateLead, onAddLead, onOpenLead }) => {
  const [nums, setNums] = useState<CallNumber[]>([]);
  const [sec, setSec] = useState<Section>('all');
  const [q, setQ] = useState('');
  const [limitN, setLimitN] = useState(60);
  const [back, setBack] = useState<string>('');           // الصف اللي بينزل متابعة
  const [when, setWhen] = useState<WhenValue | null>(null);
  const [toast, setToast] = useState('');
  /* الواتساب بيتفتح بس — والعلامة بتتحط لما يأكد إنه بعت (قبل كده كانت بتتحط
     على طول، فاللي يدوس ومايبعتش العميل يختفي من القسم ومايلاقيهوش) */
  const [pending, setPending] = useState<{ key: string; what: string } | null>(null);

  useEffect(() => subscribeBookNumbers(agentId, setNums), [agentId]);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(''), 2500); return () => clearTimeout(t); }, [toast]);

  const recent = useMemo(() => recentUnits(properties), [properties]);
  const agentName = (id?: string) => agents.find((a) => a.id === id)?.name || '';

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    leads.forEach((l) => {
      const s = bookSectionOf(l);
      if (!s) return;
      const b = bookOf(l);
      out.push({
        key: `l_${l.id}`, kind: 'lead', section: s, name: l.name, phone: l.phone,
        agentName: l.assignedAgentName || agentName(l.assignedAgentId),
        reason: b?.reason || (l as any).lostReason || 'غير مهتم / مؤجل',
        last: lastTouchAt(l), lead: l, matches: newUnitMatches(l, recent), greet: needsGreeting(l),
        sentToday: greetedToday((l as any).bookGreetedAt),
      });
    });
    const leadPhones = new Set(leads.map((l) => String(l.phone || '').replace(/\D/g, '').slice(-10)));
    nums.forEach((x) => {
      if (leadPhones.has(String(x.phone).replace(/\D/g, '').slice(-10))) return;   // بقى عميل خلاص
      const last = Math.max(x.lastAt || 0, x.greetedAt || 0);
      out.push({
        key: `n_${x.id}`, kind: 'num', section: 'calls', name: x.name || 'من غير اسم', phone: x.phone,
        agentName: x.assignedName, reason: x.reason || 'رد مش مهتم', last, num: x, matches: [],
        greet: Date.now() - last > GREET_DAYS * D,
        sentToday: greetedToday(x.greetedAt),
      });
    });
    return out.sort((a, b) => b.matches.length - a.matches.length || (a.last || 0) - (b.last || 0));
  }, [leads, nums, recent]);

  const requests = useMemo(() => leads.filter((l) => bookRequestOf(l) && !bookOf(l)), [leads]);

  const count = (s: Section) =>
    s === 'all' ? rows.length : s === 'sent' ? rows.filter((r) => r.sentToday).length : s === 'greet' ? rows.filter((r) => r.greet).length
      : s === 'match' ? rows.filter((r) => r.matches.length).length : s === 'req' ? requests.length
        : rows.filter((r) => r.section === s).length;

  const shown = useMemo(() => {
    const qq = q.trim().toLowerCase(); const qd = qq.replace(/\D/g, '');
    return rows.filter((r) =>
      (sec === 'all' || (sec === 'sent' ? r.sentToday : sec === 'greet' ? r.greet : sec === 'match' ? r.matches.length > 0 : r.section === sec)) &&
      (!qq || r.name.toLowerCase().includes(qq) || (qd.length >= 4 && r.phone.replace(/\D/g, '').includes(qd)) ||
        (r.lead && readBrief(r.lead).districts.some((d) => d.includes(q.trim())))));
  }, [rows, sec, q]);

  /* ---------- أكشنات ---------- */
  const sendWa = (r: Row, text: string, what: string) => {
    window.open(waLink(r.phone, text), '_blank', 'noopener');
    setPending({ key: r.key, what });
  };
  const confirmSent = (r: Row) => {
    if (r.lead) onUpdateLead(markGreeted(r.lead, actorName, pending?.what || '👋 رسالة الشهر اتبعتت'));
    else if (r.num) markNumberGreeted(r.num).catch(() => {});
    setPending(null);
    setToast(`اتعلّم إن ${r.name} اتبعتله — هتلاقيه في «اتبعتلهم النهارده»`);
  };
  const undoSent = (r: Row) => {
    if (r.lead) onUpdateLead(unmarkGreeted(r.lead, actorName));
    else if (r.num) markNumberGreeted(r.num, true).catch(() => {});
    setToast(`${r.name} رجع لـ«رسالة الشهر»`);
  };
  const confirmBack = async (r: Row) => {
    if (!when) return;
    if (r.lead) {
      onUpdateLead(returnFromBook(r.lead, when.at, when.label, actorName));
      setToast(`${r.name} رجع للمتابعة — ${when.label}`);
    } else if (r.num) {
      const x = r.num; const leadId = `lead_${Date.now()}`;
      const lead = {
        id: leadId, name: x.name || 'من غير اسم', phone: x.phone, status: 'contacted', source: 'cold_call',
        notes: [`من أرقام المكالمات (${x.batch})${x.reason ? ` · كان قال: ${x.reason}` : ''}`],
        assignedAgentId: x.assignedTo, assignedAgentName: x.assignedName, addedByName: actorName,
        leadKind: 'old_campaign', callBatch: x.batch, createdAt: new Date().toISOString(), lastContactDate: 'الآن',
        followUpStatus: 'pending', nextActionAt: when.at, followUpScheduledAt: when.label,
        activity: [{ at: Date.now(), by: actorName, outcome: '📒 رجع من الدفتر (أرقام المكالمات)', comment: `الميعاد: ${when.label}`, nextAt: when.at }],
      } as unknown as Lead;
      try { await logCall(x, 'interested', x.assignedTo, x.assignedName, 'رجع من الدفتر', leadId, 24); } catch { /* الرقم نفسه مش مهم لو فشل */ }
      onAddLead(lead);
      setToast(`${lead.name} بقى عميل في المتابعة — ${when.label}`);
    }
    setBack(''); setWhen(null);
  };

  const chips: [Section, string][] = [
    ['all', 'الكل'], ['match', '🏠 شقق جديدة تناسبهم'], ['greet', `👋 رسالة الشهر`],
    ['sent', '✓ اتبعتلهم النهارده'], ['mine', 'نقلتهم للدفتر'], ['lost', 'غير مهتم ومؤجل'], ['calls', 'من أرقام المكالمات'],
    ...(isAdmin ? [['req', '⏳ طلبات النقل'] as [Section, string]] : []),
  ];

  return (
    <div className="space-y-4" dir="rtl">
      {/* الرأس */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-readex font-semibold text-[30px] leading-none" style={{ color: T.ink }}>📒 دفتر العملاء</h2>
          <p className="text-[13px] mt-1.5" style={{ color: T.soft }}>اللي مالهمش خطوة دلوقتي — من غير كروت ولا مواعيد. بيرجعوا لما شقة تناسبهم أو برسالة الشهر.</p>
        </div>
      </div>

      {/* الأرقام */}
      <div className="grid grid-cols-3 gap-2">
        {([
          ['في الدفتر', count('all'), T.ink, 'all'],
          ['تناسبهم شقق جديدة', count('match'), T.green, 'match'],
          ['محتاجين رسالة الشهر', count('greet'), T.gold, 'greet'],
        ] as [string, number, string, Section][]).map(([t, v, c, s]) => (
          <button key={t} onClick={() => setSec(s)} className="rounded-[20px] border p-3 text-right transition-all"
            style={{ background: sec === s ? T.ink : T.surface, borderColor: sec === s ? T.ink : T.line }}>
            <span className="block font-readex font-semibold text-[26px] leading-none" style={{ color: sec === s ? T.ground : c }}>{n(v)}</span>
            <span className="block text-[11.5px] mt-1.5 font-bold" style={{ color: sec === s ? '#CFC7B6' : T.soft }}>{t}</span>
          </button>
        ))}
      </div>

      {/* الأقسام والبحث */}
      <div className="flex gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
        {chips.map(([s, t]) => (
          <button key={s} onClick={() => { setSec(s); setLimitN(60); }}
            className="h-9 px-3.5 rounded-full border text-[12.5px] font-bold whitespace-nowrap"
            style={sec === s ? { background: T.ink, color: T.ground, borderColor: T.ink } : { background: T.surface, color: T.ink, borderColor: T.line }}>
            {t} <span className="opacity-60 font-mono">{n(count(s))}</span>
          </button>
        ))}
      </div>
      {sec !== 'req' && (
        <label className="flex items-center gap-2 h-11 px-4 rounded-[16px] border" style={{ background: T.surface, borderColor: T.line }}>
          <Search size={16} style={{ color: T.soft }} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="دوّر بالاسم أو الرقم أو الحي"
            className="flex-1 min-w-0 bg-transparent text-sm outline-none" />
          {q && <button onClick={() => setQ('')}><X size={15} style={{ color: T.soft }} /></button>}
        </label>
      )}

      {toast && <p className="text-[12.5px] font-bold rounded-[14px] px-3.5 py-2.5" style={{ background: '#EEF5F0', color: T.green }}>{toast}</p>}

      {/* شرح القسم */}
      {sec === 'greet' && <p className="text-[12px] rounded-[14px] px-3.5 py-2.5" style={{ background: '#FBF5E6', color: '#6E5418' }}>محدش كلمهم من {GREET_DAYS} يوم. دوسة على «ابعت رسالة الشهر» بتفتح واتساب بالرسالة جاهزة وبتعلّم إنها اتبعتت — فيختفي من هنا ٣٠ يوم.</p>}
      {sec === 'match' && <p className="text-[12px] rounded-[14px] px-3.5 py-2.5" style={{ background: '#EEF5F0', color: T.green }}>شقق اتضافت في آخر أسبوعين بتناسب طلبهم. الرسالة فيها الأكواد واللينكات.</p>}

      {/* طلبات النقل — للإدارة */}
      {sec === 'req' && (
        <div className="space-y-2">
          {!requests.length && <p className="text-[13px] rounded-[16px] p-4 text-center" style={{ background: T.surface, color: T.soft }}>مفيش طلبات نقل 👏</p>}
          {requests.map((l) => {
            const rq = bookRequestOf(l)!;
            return (
              <div key={l.id} className="rounded-[20px] border p-3.5 flex flex-wrap items-center gap-3" style={{ background: T.surface, borderColor: T.line }}>
                <button onClick={() => onOpenLead(l)} className="flex-1 min-w-[180px] text-right">
                  <span className="block font-bold text-[15px]" style={{ color: T.ink }}>{l.name} <span className="font-mono text-[12px] font-medium" style={{ color: T.soft }}>{l.phone}</span></span>
                  <span className="block text-[12px]" style={{ color: T.soft }}>{rq.by} عايز ينقله: <b style={{ color: T.ink }}>«{rq.reason}»</b> · {since(rq.at)}</span>
                </button>
                <div className="flex gap-1.5">
                  <button onClick={() => { onUpdateLead(approveBook(l, actorName)); setToast(`${l.name} اتنقل للدفتر`); }} className="h-9 px-3.5 rounded-full text-[12.5px] font-bold flex items-center gap-1" style={{ background: T.ink, color: T.ground }}><Check size={14} />وافق</button>
                  <button onClick={() => onUpdateLead(rejectBook(l, actorName))} className="h-9 px-3.5 rounded-full border text-[12.5px] font-bold" style={{ borderColor: T.line, color: T.red }}>يفضل متابعة</button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* الصفوف */}
      {sec !== 'req' && (
        <div className="rounded-[24px] border overflow-hidden" style={{ background: T.surface, borderColor: T.line }}>
          {!shown.length && <p className="text-[13px] p-6 text-center" style={{ color: T.soft }}>{q ? 'مفيش حد بالبحث ده' : 'القسم ده فاضي'}</p>}
          {shown.slice(0, limitN).map((r, i) => {
            const b = r.lead ? readBrief(r.lead) : null;
            const inst = /تقسيط/.test(b?.payment || '');
            const hoods = b?.districts.length ? b.districts.map((d) => d.replace(/^الحي\s+/, '')).join('، ') : '';
            const budget = b?.budgetMax ? (b.budgetMin && b.budgetMin < b.budgetMax ? `${m(b.budgetMin)}–${m(b.budgetMax)} م` : `حتى ${m(b.budgetMax)} م`) : '';
            const secLabel = r.section === 'mine' ? 'نقلته للدفتر' : r.section === 'lost' ? 'غير مهتم / مؤجل' : 'أرقام المكالمات';
            return (
              <div key={r.key} className={`px-4 py-3.5 ${i ? 'border-t' : ''}`} style={{ borderColor: T.line }}>
                <div className="flex flex-wrap items-start gap-3">
                  <span className="w-10 h-10 shrink-0 rounded-full flex items-center justify-center font-bold text-[15px]" style={{ background: r.matches.length ? '#E3F1E8' : T.ground, color: T.ink }}>
                    {(r.name || '؟').trim().charAt(0)}
                  </span>
                  <button onClick={() => r.lead && onOpenLead(r.lead)} className="flex-1 min-w-[170px] text-right space-y-1" disabled={!r.lead}>
                    <span className="flex flex-wrap items-baseline gap-x-2">
                      <span className="font-bold text-[15px]" style={{ color: T.ink }}>{r.name}</span>
                      <span className="font-mono text-[12px]" style={{ color: T.soft }} dir="ltr">{r.phone}</span>
                      {isAdmin && r.agentName && <span className="text-[11.5px] font-bold" style={{ color: T.gold }}>· {r.agentName}</span>}
                    </span>
                    {(b?.payment || budget || hoods) && (
                      <span className="flex flex-wrap items-center gap-1.5 text-[12px]">
                        {b?.payment && <span className="px-2 py-0.5 rounded-full font-bold" style={inst ? { background: T.blue, color: '#fff' } : { background: T.ground, color: T.ink }}>{inst ? `💳 تقسيط${b.downCash ? ` · مقدم ${b.downCash >= 1e6 ? `${m(b.downCash)} م` : `${Math.round(b.downCash / 1000)} ألف`}` : ''}${b.years ? ` · ${b.years} سنين` : ''}` : '💵 كاش'}</span>}
                        {budget && <span className="font-bold" style={{ color: T.ink }}>{budget}</span>}
                        {hoods && <span style={{ color: T.soft }}>· {hoods}</span>}
                        {b?.bedrooms ? <span style={{ color: T.soft }}>· {b.bedrooms} غرف</span> : null}
                      </span>
                    )}
                    <span className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
                      <span className="px-2 py-0.5 rounded-full border" style={{ borderColor: T.line, color: T.soft }}>{secLabel}</span>
                      {r.reason !== secLabel && <span style={{ color: T.ink }}>«{r.reason}»</span>}
                      {r.last ? <span style={{ color: r.greet ? T.gold : T.soft }}>· آخر كلام {since(r.last)}</span> : null}
                      {r.num?.batch && <span style={{ color: T.soft }}>· {r.num.batch}</span>}
                    </span>
                    {r.matches.length > 0 && (
                      <span className="flex flex-wrap items-center gap-1.5 text-[11.5px] pt-0.5">
                        <span className="font-bold" style={{ color: T.green }}>🏠 تناسبه:</span>
                        {r.matches.map((p) => (
                          <span key={p.id} className="px-2 py-0.5 rounded-full font-mono font-bold" style={{ background: '#E3F1E8', color: T.green }}>
                            <span dir="ltr">{p.code}</span> · {m(Number((p as any).price) || 0)} م
                          </span>
                        ))}
                      </span>
                    )}
                  </button>
                  <div className="flex flex-wrap gap-1.5 shrink-0">
                    {r.matches.length > 0 ? (
                      <button onClick={() => sendWa(r, unitText(r.name, actorName, r.matches), `🏠 اتبعتله شقق جديدة: ${r.matches.map((p) => p.code).join('، ')}`)}
                        className="h-9 px-3 rounded-full text-[12.5px] font-bold flex items-center gap-1.5 text-white" style={{ background: T.green }}>
                        <MessageCircle size={14} />ابعتله الشقق
                      </button>
                    ) : r.greet ? (
                      <button onClick={() => sendWa(r, greetText(r.name, actorName), '👋 رسالة الشهر اتبعتت')}
                        className="h-9 px-3 rounded-full text-[12.5px] font-bold flex items-center gap-1.5" style={{ background: '#F3E6C4', color: '#6E5418' }}>
                        <MessageCircle size={14} />ابعت رسالة الشهر
                      </button>
                    ) : (
                      <a href={waLink(r.phone, '')} target="_blank" rel="noopener noreferrer"
                        className="h-9 w-9 rounded-full border flex items-center justify-center" style={{ borderColor: T.line, color: T.green }} title="واتساب">
                        <MessageCircle size={15} />
                      </a>
                    )}
                    <button onClick={() => { setBack(back === r.key ? '' : r.key); setWhen(null); }}
                      className="h-9 px-3 rounded-full text-[12.5px] font-bold flex items-center gap-1" style={{ background: T.ink, color: T.ground }}>
                      <ArrowUpLeft size={14} />نزّله متابعة
                    </button>
                  </div>
                </div>
                {pending?.key === r.key && (
                  <div className="mt-3 rounded-[16px] border p-3 flex flex-wrap items-center gap-2" style={{ borderColor: '#EBD9A6', background: '#FBF5E6' }}>
                    <span className="flex-1 min-w-[160px] text-[13px] font-bold" style={{ color: '#6E5418' }}>بعتّ الرسالة لـ {r.name.split(' ')[0]} فعلاً؟</span>
                    <button onClick={() => confirmSent(r)} className="h-9 px-4 rounded-full text-[12.5px] font-bold flex items-center gap-1" style={{ background: T.ink, color: T.ground }}><Check size={14} />أيوه اتبعتت</button>
                    <button onClick={() => setPending(null)} className="h-9 px-4 rounded-full border text-[12.5px] font-bold" style={{ borderColor: T.line, color: T.ink }}>لأ لسه</button>
                  </div>
                )}
                {r.sentToday && pending?.key !== r.key && (
                  <div className="mt-2 flex items-center gap-2 text-[11.5px]">
                    <span className="font-bold" style={{ color: T.green }}>✓ اتبعتله النهارده</span>
                    <button onClick={() => undoSent(r)} className="underline font-bold" style={{ color: T.soft }}>ماتبعتتش؟ رجّعه</button>
                  </div>
                )}
                {back === r.key && (
                  <div className="mt-3 rounded-[16px] border p-3 space-y-2" style={{ borderColor: T.line, background: T.ground }}>
                    <WhenPicker value={when} onChange={setWhen} label={`هتكلّم ${r.name.split(' ')[0]} إمتى؟`} />
                    <div className="flex gap-1.5">
                      <button disabled={!when} onClick={() => confirmBack(r)} className="flex-1 h-10 rounded-[12px] font-bold text-[13px] disabled:opacity-40" style={{ background: T.ink, color: T.ground }}>
                        {r.kind === 'num' ? 'اعمله كارت في المتابعة' : 'رجّعه للمتابعة'}
                      </button>
                      <button onClick={() => { setBack(''); setWhen(null); }} className="h-10 px-4 rounded-[12px] border font-bold text-[13px]" style={{ borderColor: T.line }}>إلغاء</button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
          {shown.length > limitN && (
            <button onClick={() => setLimitN(limitN + 60)} className="w-full py-3 border-t text-[13px] font-bold" style={{ borderColor: T.line, color: T.ink }}>
              اعرض كمان ({n(shown.length - limitN)})
            </button>
          )}
        </div>
      )}
    </div>
  );
};
export default ClientBook;
