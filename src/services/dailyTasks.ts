/*
  المهام اليومية للسيلز.

  القاعدة: مفيش مهمة بتتحسب بكلمة "خلصت". كل رقم هنا جاي من شغل
  حقيقي جوه السيستم:
    المكالمات   ← نتيجة متسجّلة على رقم من الأرقام المتوزعة
    الطلبات     ← طلب متسجّل من المطابقة (مهم / محيّر)
    الإعلانات   ← سكرين شوت مرفوع على شقة متوزعة عليه، والإدارة بتراجعه
    المتابعات   ← أكشن متسجّل على العميل النهارده
    المعاينات   ← عميل وصل «تمت المعاينة» الأسبوع ده
    الفيديو     ← فيديو اتنشر من تبويب المحتوى الأسبوع ده

  اليوم بيتقفل الساعة ٧ بالليل بتوقيت القاهرة، والجمعة إجازة.
  أي شغل بعد ٧ أو يوم الجمعة بيتحسب على يوم الشغل اللي بعده.
*/
import {
  collection, doc, setDoc, updateDoc, onSnapshot, query, where, limit,
  getDocs, getDoc, writeBatch, increment, getCountFromServer,
} from 'firebase/firestore';
import { db, cleanFirestoreData } from './firebaseService';
import { Lead, Property, ClientRequest, ViewingRequest } from '../types';
import { Project } from './projectService';
import { ContentSlot } from './salesToolsService';

/* ============================================================
   الإعدادات — الإدارة بتغيّرها من غير كود
   ============================================================ */
export interface DailyTargets {
  calls: number;
  requests: number;
  requestsImportant: number;   // للتنبيه بس — مش شرط
  ads: number;
  adsResale: number;
  adsOffPlan: number;
  viewingsWeek: number;
  videosWeek: number;
}
export interface DailySettings {
  agentIds: string[];          // مين داخل المهام (الإدارة بتختار)
  targets: DailyTargets;
  closeHour: number;           // اليوم بيتقفل الساعة كام (بتوقيت القاهرة)
  startHour: number;           // الشغل بيبدأ الساعة كام — تذكير «موجود؟» من بعدها
  /* توزيع شقق الإعلانات يدوي: الإدارة بتختار لكل سيلز شققه للأسبوع أو الشهر.
     key = أول يوم في الأسبوع (YYYY-MM-DD) أو الشهر (YYYY-MM). لما الفترة تخلص
     بيرجع أوتوماتيك. اللي مالوش اختيار بياخد من الباقي أوتوماتيك. */
  adAssign?: {
    period: 'week' | 'month'; key: string;
    /* manual = شقق بالكود لكل سيلز · hood = أحياء لكل سيلز · smart = بالتساوي مع توزيع المميز بالعدل */
    mode?: 'manual' | 'hood' | 'smart';
    map: Record<string, string[]>;
    hoods?: Record<string, string[]>;
    /* تعديل بعد التقسيم: كود الشقة ← السيلز اللي تروحله ('' = اتشالت من التوزيع) */
    moves?: Record<string, string>;
  };
  /* الشقق المميزة ⭐ — الإدارة بتختارها بإيدها، وبتفضل لحد ما تشيلها */
  adStars?: string[];
  /* حدود فئات البادجت بالمليون (مثلاً [2,3,5] = أقل من ٢ · ٢–٣ · ٣–٥ · فوق ٥) */
  adBands?: number[];
}
export const DEFAULT_BANDS = [2, 3, 5];
export const DEFAULT_TARGETS: DailyTargets = {
  calls: 50, requests: 10, requestsImportant: 7,
  ads: 7, adsResale: 5, adsOffPlan: 2,
  viewingsWeek: 5, videosWeek: 2,
};
export const DEFAULT_DAILY_SETTINGS: DailySettings = { agentIds: [], targets: DEFAULT_TARGETS, closeHour: 19, startHour: 11 };

export function subscribeDailySettings(cb: (s: DailySettings) => void, onErr?: (m: string) => void) {
  return onSnapshot(doc(db, 'settings', 'daily_tasks'), (snap) => {
    const d = (snap.data() || {}) as Partial<DailySettings>;
    cb({
      agentIds: Array.isArray(d.agentIds) ? d.agentIds : [],
      targets: { ...DEFAULT_TARGETS, ...(d.targets || {}) },
      closeHour: typeof d.closeHour === 'number' ? d.closeHour : 19,
      startHour: typeof d.startHour === 'number' ? d.startHour : 11,
      adAssign: d.adAssign && typeof d.adAssign === 'object' ? d.adAssign as any : undefined,
      adStars: Array.isArray(d.adStars) ? d.adStars : [],
      adBands: Array.isArray(d.adBands) && d.adBands.length ? d.adBands : DEFAULT_BANDS,
    });
  }, (e) => { cb(DEFAULT_DAILY_SETTINGS); onErr?.(errText(e)); });
}
export async function saveDailySettings(s: Partial<DailySettings>) {
  await setDoc(doc(db, 'settings', 'daily_tasks'), cleanFirestoreData(s), { merge: true });
}
/* التوزيع بيتكتب كله من جديد (مش دمج) — عشان «رجّعه أوتوماتيك» يمسح اختيار السيلز فعلاً */
/** المميز وفئات البادجت — بيتحفظوا لوحدهم من غير ما يلمسوا باقي الإعدادات */
export async function saveAdExtras(v: { adStars?: string[]; adBands?: number[] }) {
  const keys = Object.keys(v) as ('adStars' | 'adBands')[];
  if (!keys.length) return;
  await setDoc(doc(db, 'settings', 'daily_tasks'), v, { mergeFields: keys });
}
export async function saveAdAssign(v: NonNullable<DailySettings['adAssign']>) {
  await setDoc(doc(db, 'settings', 'daily_tasks'), { adAssign: cleanFirestoreData(v) }, { mergeFields: ['adAssign'] });
}

/* ============================================================
   يوم الشغل
   ============================================================ */
const pad = (n: number) => String(n).padStart(2, '0');

/** التاريخ والساعة واليوم بتوقيت القاهرة — مش بتوقيت الجهاز */
function cairoParts(t: number) {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', hourCycle: 'h23', weekday: 'short',
  });
  const p: Record<string, string> = {};
  f.formatToParts(new Date(t)).forEach((x) => { p[x.type] = x.value; });
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour % 24, wd: p.weekday };
}
function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number);
  const x = new Date(Date.UTC(y, m - 1, d + n));
  return `${x.getUTCFullYear()}-${pad(x.getUTCMonth() + 1)}-${pad(x.getUTCDate())}`;
}
const weekdayOf = (day: string) => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();   // 0 الأحد … 5 الجمعة 6 السبت
};

/** اليوم بالتقويم بتوقيت القاهرة (من غير قفلة ٧ ولا ترحيل الجمعة) */
export function cairoDay(t = Date.now()): string {
  const c = cairoParts(t);
  return `${c.y}-${pad(c.m)}-${pad(c.d)}`;
}
export const shiftDay = (day: string, n: number) => addDays(day, n);

/** يوم الشغل اللي اللحظة دي بتتحسب عليه */
export function workDay(t = Date.now(), closeHour = 19): string {
  const c = cairoParts(t);
  let day = `${c.y}-${pad(c.m)}-${pad(c.d)}`;
  if (c.h >= closeHour) day = addDays(day, 1);
  if (weekdayOf(day) === 5) day = addDays(day, 1);   // الجمعة → السبت
  return day;
}
/** السبت اللي الأسبوع بيبدأ بيه */
export function workWeek(day: string): string {
  return addDays(day, -((weekdayOf(day) + 1) % 7));
}
export const inWeek = (day: string, week: string) => workWeek(day) === week;
export function prevWorkDay(day: string): string {
  let d = addDays(day, -1);
  if (weekdayOf(d) === 5) d = addDays(d, -1);
  return d;
}
export function nextWorkDay(day: string): string {
  let d = addDays(day, 1);
  if (weekdayOf(d) === 5) d = addDays(d, 1);
  return d;
}
const DAY_NAMES = ['الأحد', 'الاتنين', 'التلات', 'الأربع', 'الخميس', 'الجمعة', 'السبت'];
export const dayLabel = (day: string) => `${DAY_NAMES[weekdayOf(day)]} ${day.slice(8)}/${day.slice(5, 7)}`;
/** الساعة دلوقتي بتوقيت القاهرة */
export const cairoHour = (t = Date.now()) => cairoParts(t).h;

/* ============================================================
   توزيع الشقق على السيلز — من غير تكرار، وبيلف كل أسبوع
   ============================================================
   مفيش حاجة بتتخزن: كل جهاز بيحسب نفس التوزيع من نفس الداتا.
   الأكواد مترتبة، والسيلز مترتبين، وكل أسبوع التوزيع بيتزحلق
   خطوة — فالشقة بتروح لحد تاني الأسبوع اللي بعده. */
const weekIndex = (week: string) => Math.floor(Date.parse(`${week}T00:00:00Z`) / (7 * 86400000));

export function distribute<T extends { code: string }>(items: T[], agentIds: string[], week: string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  const ids = [...agentIds].sort();
  ids.forEach((id) => out.set(id, []));
  if (!ids.length) return out;
  const sorted = [...items].filter((x) => x.code).sort((a, b) => a.code.localeCompare(b.code));
  const shift = weekIndex(week) % ids.length;
  sorted.forEach((it, i) => out.get(ids[(i + shift) % ids.length])!.push(it));
  return out;
}

/** مفتاح الفترة الحالية للتوزيع اليدوي */
export const assignKey = (period: 'week' | 'month', day: string) => (period === 'week' ? workWeek(day) : day.slice(0, 7));

/* ---------- الشقق المميزة ⭐ ----------
   لقطة: سعر المتر أقل من متوسط الحي بـ١٠٪+ (لو في الحي ٣ شقق تانية على الأقل)
   جديدة: اتنشرت الأسبوع ده · فيها فيديو */
export type StarWhy = 'deal' | 'new' | 'video';
export const STAR_LABEL: Record<StarWhy, string> = { deal: 'لقطة', new: 'جديدة', video: 'فيها فيديو' };
export function starReasons(all: Property[], now = Date.now()): Map<string, StarWhy[]> {
  const ppm = (p: any) => (Number(p.price) > 0 && Number(p.area) > 0 ? Number(p.price) / Number(p.area) : 0);
  const byHood = new Map<string, number[]>();
  all.forEach((p: any) => { const v = ppm(p); if (v) byHood.set(p.neighborhood, [...(byHood.get(p.neighborhood) || []), v]); });
  const week = workWeek(cairoDay(now));
  const out = new Map<string, StarWhy[]>();
  all.forEach((p: any) => {
    const why: StarWhy[] = [];
    const v = ppm(p);
    const peers = (byHood.get(p.neighborhood) || []).filter((x) => x !== v);
    if (v && peers.length >= 3) {
      const avg = peers.reduce((t, x) => t + x, 0) / peers.length;
      if (v <= avg * 0.9) why.push('deal');
    }
    const t = Date.parse(p.createdAt || '');
    if (t && workWeek(cairoDay(t)) === week) why.push('new');
    if (String(p.videoUrl || '').trim()) why.push('video');
    if (why.length) out.set(p.code, why);
  });
  return out;
}

/* ---------- فئات البادجت ---------- */
export const priceOf = (p: any) => Number(p?.price || p?.askingPrice || 0) || 0;
const fmtM = (x: number) => (Math.round(x * 10) / 10).toLocaleString('en-US');
/** رقم الفئة: 0..bands.length — والشقة اللي من غير سعر بتاخد -1 */
export function bandOf(price: number, bands: number[]): number {
  if (!price) return -1;
  const m = price / 1e6;
  const i = bands.findIndex((b) => m < b);
  return i === -1 ? bands.length : i;
}
export function bandLabels(bands: number[]): string[] {
  const b = [...bands].sort((x, y) => x - y);
  return [`أقل من ${fmtM(b[0])} م`, ...b.slice(1).map((x, i) => `${fmtM(b[i])}–${fmtM(x)} م`), `فوق ${fmtM(b[b.length - 1])} م`];
}
export const bandName = (i: number, bands: number[]) => (i < 0 ? 'من غير سعر' : bandLabels(bands)[i] || '');

/** اقتراح مميز: أحسن ٣ لقطات في كل فئة (سعر المتر أقل من متوسط الحي بـ١٠٪+) — مجرد اقتراح */
export function starSuggestions(all: Property[], bands: number[], perBand = 3): Map<string, number> {
  const ppm = (p: any) => (priceOf(p) > 0 && Number(p.area) > 0 ? priceOf(p) / Number(p.area) : 0);
  const byHood = new Map<string, number[]>();
  all.forEach((p: any) => { const v = ppm(p); if (v) byHood.set(p.neighborhood, [...(byHood.get(p.neighborhood) || []), v]); });
  const cands: { code: string; band: number; pct: number }[] = [];
  all.forEach((p: any) => {
    const v = ppm(p);
    const peers = (byHood.get(p.neighborhood) || []).filter((x) => x !== v);
    if (!v || peers.length < 3) return;
    const avg = peers.reduce((t, x) => t + x, 0) / peers.length;
    const pct = Math.round((1 - v / avg) * 100);
    if (pct >= 10) cands.push({ code: p.code, band: bandOf(priceOf(p), bands), pct });
  });
  const out = new Map<string, number>();
  const groups = new Map<number, typeof cands>();
  cands.forEach((c) => groups.set(c.band, [...(groups.get(c.band) || []), c]));
  groups.forEach((g) => g.sort((x, y) => y.pct - x.pct).slice(0, perBand).forEach((c) => out.set(c.code, c.pct)));
  return out;
}

/** التعديلات اللي الإدارة عملتها بعد التقسيم (نقل شقة لسيلز تاني أو شيلها) */
function applyMoves<T extends { code: string }>(out: Map<string, T[]>, items: T[], moves: Record<string, string> | undefined, agentIds: string[]) {
  if (!moves) return out;
  Object.entries(moves).forEach(([code, to]) => {
    const it = items.find((x) => x.code === code);
    if (!it) return;
    out.forEach((l, id) => out.set(id, l.filter((x) => x.code !== code)));
    if (to && agentIds.includes(to)) out.set(to, [...(out.get(to) || []), it]);
  });
  return out;
}

/** التوزيع الفعلي حسب طريقة الإدارة (يدوي / بالحي / بالتساوي الذكي) في الفترة الحالية، والباقي أوتوماتيك */
export function distributeFor<T extends { code: string; neighborhood?: string }>(items: T[], s: DailySettings, day: string, isStar?: (code: string) => boolean): Map<string, T[]> {
  const a = s.adAssign;
  const live = !!a && a.key === assignKey(a.period, day);
  return applyMoves(baseDistribute(items, s, day, isStar), items, live ? a!.moves : undefined, s.agentIds);
}
function baseDistribute<T extends { code: string; neighborhood?: string }>(items: T[], s: DailySettings, day: string, isStar?: (code: string) => boolean): Map<string, T[]> {
  const week = workWeek(day);
  const a = s.adAssign;
  const live = !!a && a.key === assignKey(a.period, day);
  const mode = (live && a!.mode) || 'manual';
  if (live && mode === 'smart') {
    /* بالبادجت: كل فئة سعر بتتقسم بالدور على الكل (المميز فيها الأول)،
       والدور بيكمّل من فئة للتانية — فكل واحد ياخد من كل الأسعار ونفس العدد تقريباً */
    const ids = [...s.agentIds].sort();
    const out = new Map<string, T[]>(); ids.forEach((id) => out.set(id, []));
    if (!ids.length) return out;
    const bands = [...(s.adBands?.length ? s.adBands : DEFAULT_BANDS)].sort((x, y) => x - y);
    const byCode = (x: T, y: T) => x.code.localeCompare(y.code);
    const groups = new Map<number, T[]>();
    items.filter((x) => x.code).forEach((x) => { const b = bandOf(priceOf(x), bands); groups.set(b, [...(groups.get(b) || []), x]); });
    let c = weekIndex(week) % ids.length;
    [...groups.keys()].sort((x, y) => x - y).forEach((b) => {
      const g = groups.get(b)!;
      [...g.filter((x) => isStar?.(x.code)).sort(byCode), ...g.filter((x) => !isStar?.(x.code)).sort(byCode)]
        .forEach((it) => { out.get(ids[c % ids.length])!.push(it); c++; });
    });
    return out;
  }
  const pickers: Record<string, (it: T) => boolean> = {};
  if (live && mode === 'hood') {
    Object.entries(a!.hoods || {}).forEach(([id, hs]) => { if (hs?.length) { const set = new Set(hs); pickers[id] = (it) => set.has(String(it.neighborhood || '')); } });
  } else if (live) {
    Object.entries(a!.map || {}).forEach(([id, cs]) => { if (cs?.length) { const set = new Set(cs.map((c) => c.toUpperCase())); pickers[id] = (it) => set.has(String(it.code).toUpperCase()); } });
  }
  const manual = s.agentIds.filter((id) => pickers[id]);
  if (!manual.length) return distribute(items, s.agentIds, week);
  const taken = new Set<string>();
  const out = new Map<string, T[]>();
  manual.forEach((id) => {
    const mine = items.filter(pickers[id]);
    mine.forEach((it) => taken.add(it.code));
    out.set(id, mine);
  });
  const rest = s.agentIds.filter((id) => !manual.includes(id));
  distribute(items.filter((it) => !taken.has(it.code)), rest, week).forEach((v, k) => out.set(k, v));
  return out;
}

/** الشقق اللي مع أكتر من سيلز: كود ← مين */
export function duplicatesOf(...maps: Map<string, { code: string }[]>[]): Map<string, string[]> {
  const who = new Map<string, string[]>();
  maps.forEach((m) => m.forEach((list, id) => list.forEach((it) => who.set(it.code, [...(who.get(it.code) || []), id]))));
  return new Map([...who].filter(([, ids]) => new Set(ids).size > 1).map(([c, ids]) => [c, [...new Set(ids)]]));
}

/** الشقق اللي تنفع تتعلن: ريسيل منشورة ومش واقفة ومش مباعة */
export const advertisableResale = (props: Property[]) => props.filter((p: any) =>
  p.code && p.category !== 'off_plan' && !p.viewingsPaused && p.allowPublish !== false
  && p.status !== 'sold' && !p.isSold && !String(p.id || '').startsWith('_'));
export const advertisableProjects = (projects: Project[]) => projects.filter((p) => p.code && !p.hidden);

/* ============================================================
   أرقام المكالمات
   ============================================================ */
export type CallOutcome = 'interested' | 'not_interested' | 'no_answer' | 'wrong';
export const OUTCOME_LABEL: Record<CallOutcome, string> = {
  interested: 'رد ومهتم', not_interested: 'رد مش مهتم', no_answer: 'مردش', wrong: 'رقم غلط',
};
/* مردش ٣ مرات = بيطلع من القايمة */
export const MAX_NO_ANSWER = 3;
/* مردش ← يرجع بعد ٣ ساعات */
export const RETRY_HOURS = 3;
export const NOT_INTERESTED_REASONS = ['مش بيدوّر دلوقتي', 'الأسعار عالية عليه', 'اشترى خلاص', 'مش عايز المنطقة', 'بيدوّر إيجار', 'سبب تاني'];

/** حالة الرقم للعرض — والأرقام القديمة: «رقم غلط» بعد ٣ محاولات كان معناه «مابيردش» */
export type CallView = 'pending' | 'no_answer' | 'gave_up' | 'wrong' | 'not_interested' | 'recall' | 'interested';
export const VIEW_LABEL: Record<CallView, string> = {
  pending: 'جديد', no_answer: 'مردش', gave_up: 'مابيردش', wrong: 'رقم غلط',
  not_interested: 'مش مهتم', recall: 'هيتكلم تاني', interested: 'اتحوّل عميل',
};
export function callView(n: CallNumber): CallView {
  if (n.status === 'wrong' && (n.attempts || 0) >= MAX_NO_ANSWER && !n.history?.length) return 'gave_up';
  return n.status as CallView;
}

export interface CallNumber {
  id: string;                  // الرقم نفسه (١١ رقم) — فمفيش رقم يتكرر
  phone: string;
  name?: string;
  note?: string;               // من الشيت
  batch: string;               // اسم الدفعة
  assignedTo: string;
  assignedName: string;
  /* recall = مش مهتم بس هيتكلم تاني بعد مدة · gave_up = مردش ٣ مرات (مابيردش) */
  status: 'pending' | CallOutcome | 'recall' | 'gave_up';
  attempts: number;
  noAnswers?: number;          // كام مرة مردش
  nextAt?: number;             // مردش: يرجع يتكلم إمتى
  reason?: string;             // مش مهتم: ليه
  recallAt?: number;           // مش مهتم: يرجع إمتى (لو اختار)
  wonAfter?: number;           // اتحوّل عميل بعد كام مردش
  prevBy?: string;             // كان مع مين قبل ما يتوزع تاني
  history?: { at: number; by: string; outcome: string; note?: string }[];
  lastAt?: number;
  lastDay?: string;
  lastBy?: string;
  lastNote?: string;
  leadId?: string;
  greetedAt?: number;          // 📒 رسالة الشهر اتبعتت إمتى
  source?: string;             // المشروع أو مصدر الأرقام (اختياري وقت الرفع)
  projectCode?: string;        // لو المصدر مشروع عندنا
  createdAt: number;
}

/** أرقامي اللي لسه محتاجة مكالمة: الجديدة، واللي مردش (أقل من ٣ مرات).
    استعلامين بمساواة بس — من غير index مركّب، ومن غير ما نقرا
    كل أرقامه (مئات القراءات كل فتحة). */
export function subscribeMyNumbers(agentId: string, cb: (l: CallNumber[]) => void, onErr?: (m: string) => void) {
  if (!agentId) { cb([]); return () => {}; }
  let fresh: CallNumber[] = [], retry: CallNumber[] = [];
  const emit = () => cb([
    ...fresh.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)),
    ...retry.sort((a, b) => (a.nextAt || a.lastAt || 0) - (b.nextAt || b.lastAt || 0)),
    ...back.filter((x) => (x.recallAt || 0) <= Date.now()),
  ]);
  const listen = (status: string, set: (l: CallNumber[]) => void) => onSnapshot(
    query(collection(db, 'call_list'), where('assignedTo', '==', agentId), where('status', '==', status), limit(80)),
    (snap) => { const l: CallNumber[] = []; snap.forEach((d) => l.push(d.data() as CallNumber)); set(l); emit(); },
    (e) => { set([]); emit(); onErr?.(errText(e)); },
  );
  let back: CallNumber[] = [];
  const u1 = listen('pending', (l) => { fresh = l; });
  const u2 = listen('no_answer', (l) => { retry = l; });
  /* مش مهتم وطلب نكلّمه تاني — بيظهر لما ميعاده ييجي */
  const u3 = listen('recall', (l) => { back = l; });
  return () => { u1(); u2(); u3(); };
}

/** 📒 أرقام «رد مش مهتم» للدفتر — للسيلز أرقامه، وللإدارة كله (agentId = null) */
export function subscribeBookNumbers(agentId: string | null, cb: (l: CallNumber[]) => void) {
  const parts: Record<string, CallNumber[]> = {};
  const emit = () => cb(Object.values(parts).flat().sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0)));
  const listen = (status: string) => onSnapshot(
    agentId
      ? query(collection(db, 'call_list'), where('assignedTo', '==', agentId), where('status', '==', status), limit(300))
      : query(collection(db, 'call_list'), where('status', '==', status), limit(600)),
    (snap) => { const l: CallNumber[] = []; snap.forEach((d) => l.push(d.data() as CallNumber)); parts[status] = l; emit(); },
    () => { parts[status] = []; emit(); },
  );
  const u1 = listen('not_interested');
  const u2 = listen('recall');
  return () => { u1(); u2(); };
}
/** رسالة الشهر اتبعتت لرقم من أرقام المكالمات */
export async function markNumberGreeted(n: CallNumber, undo = false) {
  await updateDoc(doc(db, 'call_list', n.id), { greetedAt: undo ? 0 : Date.now() });
}

/** مكالمات يوم معيّن لسيلز معيّن — للإدارة */
export async function numbersCalledOn(agentId: string, day: string): Promise<CallNumber[]> {
  const snap = await getDocs(query(collection(db, 'call_list'), where('lastBy', '==', agentId), where('lastDay', '==', day)));
  const l: CallNumber[] = []; snap.forEach((d) => l.push(d.data() as CallNumber));
  return l.sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0));
}

export async function remainingNumbers(agentId: string): Promise<number> {
  const c = await getCountFromServer(query(collection(db, 'call_list'), where('assignedTo', '==', agentId), where('status', '==', 'pending')));
  return c.data().count;
}

/** تسجيل نتيجة مكالمة + عدّاد اليوم.
    مردش: بيرجع بعد ٣ ساعات، وبعد ٣ مرات بيتسجّل «مابيردش» (مش بيتمسح).
    مش مهتم: لازم سبب، ولو اختار «كلّمه تاني» بيرجعله في الميعاد.
    كل نتيجة بتتحفظ في تاريخ الرقم — عشان السجل يقول حصل إيه بالظبط. */
export async function logCall(
  n: CallNumber, outcome: CallOutcome, agentId: string, agentName: string, note = '', leadId?: string, closeHour = 19,
  extra: { reason?: string; recallDays?: number } = {},
) {
  const now = Date.now();
  const day = workDay(now, closeHour);
  const attempts = (n.attempts || 0) + 1;
  const noAnswers = (n.noAnswers ?? (n.status === 'no_answer' ? (n.attempts || 0) : 0)) + (outcome === 'no_answer' ? 1 : 0);
  let status: CallNumber['status'] = outcome;
  const patch: Record<string, any> = { attempts, noAnswers, lastAt: now, lastDay: day, lastBy: agentId, lastNote: note || null, leadId: leadId || n.leadId || null };
  if (outcome === 'no_answer') {
    status = noAnswers >= MAX_NO_ANSWER ? 'gave_up' : 'no_answer';
    patch.nextAt = now + RETRY_HOURS * 3600000;
  } else if (outcome === 'not_interested') {
    patch.reason = extra.reason || null;
    if (extra.recallDays) { status = 'recall'; patch.recallAt = now + extra.recallDays * 86400000; }
    else patch.recallAt = null;
  } else if (outcome === 'interested') {
    patch.wonAfter = noAnswers;
  }
  patch.status = status;
  const entry = cleanFirestoreData({ at: now, by: agentName, outcome: OUTCOME_LABEL[outcome], note: [extra.reason, note].filter(Boolean).join(' — ') || undefined });
  patch.history = [...(n.history || []), entry].slice(-20);
  const batch = writeBatch(db);
  batch.update(doc(db, 'call_list', n.id), patch);
  batch.set(doc(db, 'sales_daily', `${agentId}_${day}`), {
    agentId, agentName, day, updatedAt: now,
    calls: increment(1), [outcome]: increment(1),
  }, { merge: true });
  await batch.commit();
}

/** السجل كله — للإدارة (قراية واحدة لما تفتحه) */
/** الرقم ده من أرقام المكالمات المرفوعة؟ بيرجّع اسم الدفعة أو '' */
export async function callBatchForPhone(phone: string): Promise<string> {
  const d = String(phone || '').replace(/\D/g, '');
  if (d.length < 10) return '';
  const last = d.slice(-10);
  for (const id of [...new Set([d, '0' + last, '20' + last, last])]) {
    try {
      const s = await getDoc(doc(db, 'call_list', id));
      if (s.exists()) return String((s.data() as any).batch || 'أرقام المكالمات');
    } catch { return ''; }
  }
  return '';
}

export async function allCallNumbers(): Promise<CallNumber[]> {
  const snap = await getDocs(collection(db, 'call_list'));
  const l: CallNumber[] = []; snap.forEach((d) => l.push(d.data() as CallNumber));
  return l;
}

/** توزيع أرقام تاني على سيلز تانيين (بالدور) — بترجع «جديد» */
export async function reassignNumbers(list: CallNumber[], agents: { id: string; name: string }[], by: string) {
  if (!agents.length) throw new Error('اختار السيلز');
  const now = Date.now();
  for (let i = 0; i < list.length; i += 400) {
    const b = writeBatch(db);
    list.slice(i, i + 400).forEach((x, j) => {
      const a = agents[(i + j) % agents.length];
      b.update(doc(db, 'call_list', x.id), {
        assignedTo: a.id, assignedName: a.name, status: 'pending', attempts: 0, noAnswers: 0,
        nextAt: null, recallAt: null, prevBy: x.assignedName || x.assignedTo || null,
        history: [...(x.history || []), { at: now, by, outcome: `اتوزّع تاني على ${a.name}` }].slice(-20),
      });
    });
    await b.commit();
  }
}

/** رفع أرقام وتوزيعها بالدور على اللي الإدارة اختارتهم */
export interface SkippedNumber { phone: string; name?: string; why: 'sheet' | 'list' | 'client'; withName?: string; status?: string; batch?: string }
export async function uploadNumbers(
  rows: { phone: string; name?: string; note?: string }[],
  agents: { id: string; name: string }[],
  batchName: string,
  knownPhones: Map<string, string> | Set<string>,
  extra: { source?: string; projectCode?: string } = {},
): Promise<{ added: number; dupes: number; clients: number; skipped: SkippedNumber[] }> {
  if (!agents.length) throw new Error('اختار السيلز اللي هيتوزع عليهم');
  // الأرقام الموجودة قبل كده — عشان رقم مايتوزعش مرتين (ونعرف هو مع مين)
  const existing = new Map<string, CallNumber>();
  const snap = await getDocs(collection(db, 'call_list'));
  snap.forEach((d) => existing.set(d.id, d.data() as CallNumber));

  let dupes = 0, clients = 0;
  const skipped: SkippedNumber[] = [];
  const fresh: typeof rows = [];
  const seen = new Set<string>();
  rows.forEach((r) => {
    const id = r.phone.replace(/\D/g, '');
    if (seen.has(id)) { dupes++; skipped.push({ phone: r.phone, name: r.name, why: 'sheet' }); return; }
    const ex = existing.get(id);
    if (ex) {
      dupes++;
      skipped.push({ phone: r.phone, name: r.name || ex.name, why: 'list', withName: ex.assignedName || '—', status: VIEW_LABEL[callView(ex)] || ex.status, batch: ex.batch });
      return;
    }
    seen.add(id);
    const k = id.slice(-10);
    if (knownPhones.has(k)) {
      clients++;
      skipped.push({ phone: r.phone, name: r.name, why: 'client', withName: knownPhones instanceof Map ? (knownPhones.get(k) || '—') : '—' });
      return;
    }
    fresh.push(r);
  });

  // بالدور، فالقسمة بتطلع متساوية
  const now = Date.now();
  for (let i = 0; i < fresh.length; i += 400) {
    const b = writeBatch(db);
    fresh.slice(i, i + 400).forEach((r, j) => {
      const a = agents[(i + j) % agents.length];
      const id = r.phone.replace(/\D/g, '');
      b.set(doc(db, 'call_list', id), cleanFirestoreData({
        id, phone: r.phone, name: r.name || undefined, note: r.note || undefined,
        batch: batchName || 'دفعة', assignedTo: a.id, assignedName: a.name,
        source: extra.source || undefined, projectCode: extra.projectCode || undefined,
        status: 'pending', attempts: 0, createdAt: now,
      }));
    });
    await b.commit();
  }
  /* 🔔 إشعار لكل سيلز: «الإدارة رفعتلك X رقم جديد» — بيظهر فوق في الـ CRM لحد ما يفتحه */
  if (fresh.length) {
    const per = new Map<string, number>();
    fresh.forEach((_, i) => { const a = agents[i % agents.length]; per.set(a.id, (per.get(a.id) || 0) + 1); });
    const nb = writeBatch(db);
    per.forEach((count, agentId) => {
      const ref = doc(collection(db, 'staff_notices'));
      nb.set(ref, { id: ref.id, to: agentId, kind: 'numbers', count, batch: batchName || 'دفعة', at: now, seen: false });
    });
    await nb.commit().catch(() => { /* الإشعار جانبي — الأرقام اتوزعت خلاص */ });
  }
  return { added: fresh.length, dupes, clients, skipped };
}

/* ============================================================
   🔔 إشعارات للسيلز من الإدارة (أرقام جديدة اترفعت…)
   ============================================================ */
export interface StaffNotice { id: string; to: string; kind: 'numbers'; count: number; batch: string; at: number; seen: boolean }
export function subscribeMyNotices(agentId: string, cb: (l: StaffNotice[]) => void) {
  return onSnapshot(
    query(collection(db, 'staff_notices'), where('to', '==', agentId), where('seen', '==', false), limit(20)),
    (snap) => cb(snap.docs.map((d) => d.data() as StaffNotice).sort((a, b) => b.at - a.at)),
    () => cb([]),
  );
}
export async function markNoticesSeen(ids: string[]) {
  const b = writeBatch(db);
  ids.forEach((id) => b.update(doc(db, 'staff_notices', id), { seen: true, seenAt: Date.now() }));
  await b.commit();
}

/* ============================================================
   عدّاد اليوم لكل سيلز (المكالمات + الإجازة)
   ============================================================ */
export interface SalesDay {
  agentId: string; agentName?: string; day: string;
  calls?: number; interested?: number; not_interested?: number; no_answer?: number; wrong?: number;
  off?: boolean; offBy?: string;
}
export function subscribeSalesDays(day: string, cb: (l: SalesDay[]) => void, onErr?: (m: string) => void) {
  return onSnapshot(query(collection(db, 'sales_daily'), where('day', '==', day)), (snap) => {
    const l: SalesDay[] = []; snap.forEach((d) => l.push(d.data() as SalesDay)); cb(l);
  }, (e) => { cb([]); onErr?.(errText(e)); });
}
export function subscribeMyDay(agentId: string, day: string, cb: (d: SalesDay | null) => void, onErr?: (m: string) => void) {
  if (!agentId) { cb(null); return () => {}; }
  return onSnapshot(doc(db, 'sales_daily', `${agentId}_${day}`), (snap) => cb(snap.exists() ? (snap.data() as SalesDay) : null),
    (e) => { cb(null); onErr?.(errText(e)); });
}
export async function setDayOff(agentId: string, agentName: string, day: string, off: boolean, by: string) {
  await setDoc(doc(db, 'sales_daily', `${agentId}_${day}`), { agentId, agentName, day, off, offBy: by, updatedAt: Date.now() }, { merge: true });
}

/* ============================================================
   الإعلانات — سكرين شوت والإدارة بتراجع
   ============================================================ */
export type AdKind = 'resale' | 'offplan';
export interface AdPost {
  id: string;
  agentId: string; agentName: string;
  day: string;
  code: string; kind: AdKind; title: string;
  shotUrl: string;
  postUrl?: string;
  status: 'pending' | 'approved' | 'rejected';
  reason?: string;
  reviewedBy?: string; reviewedAt?: number;
  at: number;
}
export async function submitAd(a: Omit<AdPost, 'id' | 'status' | 'at'>) {
  const id = `${a.agentId}_${a.day}_${a.code}`;
  await setDoc(doc(db, 'ad_posts', id), cleanFirestoreData({ ...a, id, status: 'pending', at: Date.now() }));
  return id;
}
export function subscribeMyAds(agentId: string, day: string, cb: (l: AdPost[]) => void, onErr?: (m: string) => void) {
  if (!agentId) { cb([]); return () => {}; }
  return onSnapshot(query(collection(db, 'ad_posts'), where('agentId', '==', agentId), where('day', '==', day)), (snap) => {
    const l: AdPost[] = []; snap.forEach((d) => l.push(d.data() as AdPost)); cb(l.sort((a, b) => b.at - a.at));
  }, (e) => { cb([]); onErr?.(errText(e)); });
}
export function subscribeAdsOfDay(day: string, cb: (l: AdPost[]) => void, onErr?: (m: string) => void) {
  return onSnapshot(query(collection(db, 'ad_posts'), where('day', '==', day)), (snap) => {
    const l: AdPost[] = []; snap.forEach((d) => l.push(d.data() as AdPost)); cb(l.sort((a, b) => b.at - a.at));
  }, (e) => { cb([]); onErr?.(errText(e)); });
}
export function subscribePendingAds(cb: (l: AdPost[]) => void, onErr?: (m: string) => void) {
  return onSnapshot(query(collection(db, 'ad_posts'), where('status', '==', 'pending'), limit(100)), (snap) => {
    const l: AdPost[] = []; snap.forEach((d) => l.push(d.data() as AdPost)); cb(l.sort((a, b) => a.at - b.at));
  }, (e) => { cb([]); onErr?.(errText(e)); });
}
export async function reviewAd(id: string, ok: boolean, by: string, reason = '') {
  await updateDoc(doc(db, 'ad_posts', id), cleanFirestoreData({
    status: ok ? 'approved' : 'rejected', reason: ok ? undefined : reason, reviewedBy: by, reviewedAt: Date.now(),
  }) as any);
}

/* ============================================================
   حساب التقدّم — دوال صافية، بتتجرّب لوحدها
   ============================================================ */
export interface Progress {
  calls: { done: number; interested: number; answered: number; noAnswer: number; wrong: number };
  requests: { done: number; important: number; undecided: number; unclassified: number; leads: { id: string; name: string; priority?: string }[] };
  ads: { done: number; resale: number; offplan: number; pending: number; rejected: number };
  followUps: { done: number; left: number };
  viewingsWeek: number;
  videosWeek: number;
  off: boolean;
}

const reqOf = (l: Lead) => (l as any).clientRequest as (ClientRequest & { priority?: string; firstAt?: number }) | undefined;

export function computeProgress(args: {
  agentId: string; agentName: string; day: string; closeHour: number;
  leads: Lead[]; salesDay: SalesDay | null; ads: AdPost[];
  viewings?: ViewingRequest[]; slots?: ContentSlot[]; slotWeekKey?: string;
  now?: number;
}): Progress {
  const { agentId, agentName, day, closeHour, leads, salesDay, ads } = args;
  const now = args.now ?? Date.now();
  const mine = leads.filter((l) => l.assignedAgentId === agentId || (!l.assignedAgentId && l.assignedAgentName === agentName));
  const wd = (t?: number) => (typeof t === 'number' && t > 0 ? workDay(t, closeHour) : '');
  const week = workWeek(day);

  // المكالمات
  const sd = salesDay || ({} as SalesDay);
  const interested = sd.interested || 0, notInt = sd.not_interested || 0;
  const calls = { done: sd.calls || 0, interested, answered: interested + notInt, noAnswer: sd.no_answer || 0, wrong: sd.wrong || 0 };

  // الطلبات: أول تسجيل للطلب بس — التعديل مابيتحسبش تاني
  const reqLeads = mine.filter((l) => { const r = reqOf(l); return r && wd(r.firstAt || r.createdAt) === day; });
  const requests = {
    done: reqLeads.length,
    important: reqLeads.filter((l) => reqOf(l)!.priority === 'important').length,
    undecided: reqLeads.filter((l) => reqOf(l)!.priority === 'undecided').length,
    unclassified: reqLeads.filter((l) => !reqOf(l)!.priority).length,
    leads: reqLeads.map((l) => ({ id: l.id, name: l.name, priority: reqOf(l)!.priority })),
  };

  // الإعلانات: المرفوض مابيتحسبش
  const live = ads.filter((a) => a.agentId === agentId && a.day === day && a.status !== 'rejected');
  const adsP = {
    done: live.length,
    resale: live.filter((a) => a.kind === 'resale').length,
    offplan: live.filter((a) => a.kind === 'offplan').length,
    pending: live.filter((a) => a.status === 'pending').length,
    rejected: ads.filter((a) => a.agentId === agentId && a.day === day && a.status === 'rejected').length,
  };

  // المتابعات: اللي اتعمل عليه أكشن النهارده، واللي لسه ميعاده جه ومحدش لمسه
  const touched = new Set(mine.filter((l) => (l.activity || []).some((a) => wd(a.at) === day && (a as any).kind !== 'note')).map((l) => l.id));
  const isToday = day === workDay(now, closeHour);
  const left = isToday
    ? mine.filter((l) => !touched.has(l.id) && l.status !== 'closed' && l.status !== 'lost'
        && l.followUpStatus !== 'completed' && typeof l.nextActionAt === 'number' && l.nextActionAt > 0
        && wd(l.nextActionAt) <= day).length
    : 0;
  const followUps = { done: touched.size, left };

  // المعاينات: عميل وصل «تمت المعاينة» الأسبوع ده (من الكارت أو من طلب المعاينة)
  const viewed = new Set<string>();
  mine.forEach((l) => {
    if ((l.activity || []).some((a) => /تمت المعاينة/.test(a.outcome || '') && inWeek(wd(a.at), week))) viewed.add(l.id);
  });
  (args.viewings || []).forEach((v) => {
    if (v.requestingAgentId !== agentId || v.status !== 'completed') return;
    const t = v.completedAtTimestamp || v.scheduledAtTimestamp;
    if (t && inWeek(wd(t), week)) viewed.add(v.leadId || v.id);
  });

  // الفيديو: اتنشر من تبويب المحتوى الأسبوع ده
  const videosWeek = (args.slots || []).filter((s) => s.agentId === agentId && s.publishedAt
    && (args.slotWeekKey ? s.weekKey === args.slotWeekKey : inWeek(wd(s.publishedAt), week))).length;

  return { calls, requests, ads: adsP, followUps, viewingsWeek: viewed.size, videosWeek, off: !!sd.off };
}

/** نسبة الإنجاز الكلية لليوم (المهام اليومية بس) */
export function dayScore(p: Progress, t: DailyTargets): number {
  const part = (d: number, target: number) => (target > 0 ? Math.min(1, d / target) : 1);
  const fu = p.followUps.done + p.followUps.left;
  /* المتابعات بتدخل بس لو فيه متابعات النهارده — وإلا اللي ماعملش
     حاجة كان بياخد ٢٥٪ ببلاش */
  const parts = [part(p.calls.done, t.calls), part(p.requests.done, t.requests), part(p.ads.done, t.ads)];
  if (fu) parts.push(p.followUps.done / fu);
  return Math.round((parts.reduce((s, x) => s + x, 0) / parts.length) * 100);
}

export function errText(e: any): string {
  const c = String(e?.code || '');
  if (c.includes('permission')) return 'السيستم رفض العملية (صلاحيات) — لازم firebase deploy للقواعد الجديدة';
  if (c.includes('failed-precondition')) return 'Firestore محتاج index للاستعلام ده';
  if (c.includes('unavailable')) return 'مفيش اتصال بالسيرفر دلوقتي';
  return e?.message || 'حصلت مشكلة';
}
