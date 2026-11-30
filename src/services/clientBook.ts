import { Lead, Property } from '../types';
import { matchDetailed, readBrief } from './clientBrief';

/*
  📒 دفتر العملاء
  ─────────────────
  المسار للعملاء اللي في حاجة شغالة معاهم (كروت بمواعيد).
  الدفتر للباقيين: من غير كروت ولا مواعيد ولا أحمر — ومتابعتهم من نوع تاني:
    • شقة جديدة تناسب طلبه ← رسالة جاهزة
    • رسالة الشهر: اللي محدش كلّمه من ٣٠ يوم
  أقسام الدفتر عند كل سيلز:
    • «حطيتهم في الدفتر»  — السيلز طلب والإدارة وافقت
    • «غير مهتم ومؤجل»     — بيدخلوا لوحدهم (مرحلة «غير مهتم / مؤجل»)
    • «من أرقام المكالمات» — «رد مش مهتم» من أرقام المكالمات (في ملف تاني)
*/

export const GREET_DAYS = 30;
export const NEW_UNIT_DAYS = 14;
const D = 864e5;

export interface BookInfo { at: number; by: string; reason: string; approvedBy?: string }
export interface BookRequest { at: number; by: string; reason: string }

export const BOOK_REASONS = ['مش دلوقتي', 'بيدوّر بعدين', 'مابيردش', 'طلبه مش متاح عندنا', 'الأسعار عالية عليه'];

export const bookOf = (l: Lead): BookInfo | null => ((l as any).book && (l as any).book.at ? (l as any).book : null);
export const bookRequestOf = (l: Lead): BookRequest | null => ((l as any).bookRequest && (l as any).bookRequest.at ? (l as any).bookRequest : null);

/** في الدفتر (مش في المسار ولا المتابعات) — اللي الإدارة وافقت على نقله */
export const inBook = (l: Lead) => !!bookOf(l) && l.status !== 'closed';
/** قسم الدفتر بتاع العميل */
export type BookSection = 'mine' | 'lost';
export const bookSectionOf = (l: Lead): BookSection | null =>
  l.status === 'closed' ? null : bookOf(l) ? 'mine' : l.status === 'lost' ? 'lost' : null;

/** آخر مرة حد اتكلم معاه (أكشن أو رسالة الشهر) */
export function lastTouchAt(l: Lead): number {
  const acts = ((l as any).activity || []) as any[];
  const a = acts.find((e) => e && typeof e.at === 'number' && e.kind !== 'note')?.at || 0;
  const g = Number((l as any).bookGreetedAt) || 0;
  const c = Date.parse(String(l.createdAt || '')) || 0;
  return Math.max(a, g, bookOf(l)?.at || 0, c);
}
export const needsGreeting = (l: Lead, now = Date.now()) => now - lastTouchAt(l) > GREET_DAYS * D;

/** شقق اتضافت في آخر أسبوعين وبتناسب طلبه */
export function newUnitMatches(l: Lead, recent: Property[]): Property[] {
  if (!recent.length) return [];
  const b = readBrief(l);
  if (!b.budgetMax && !b.districts.length) return [];
  return matchDetailed(l, recent, { tolerance: 0.05 }).map((m) => m.property).slice(0, 3);
}
export const recentUnits = (properties: Property[], now = Date.now()) =>
  properties.filter((p) => {
    const t = Date.parse(String((p as any).createdAt || ''));
    return t && now - t < NEW_UNIT_DAYS * D && (p as any).status !== 'sold' && (p as any).isSold !== true;
  });

/* ---------- رسايل جاهزة ---------- */
const first = (n: string) => String(n || '').trim().split(/\s+/)[0] || '';
export const greetText = (name: string, agent: string) =>
  `أهلاً ${first(name)} 👋 معاك ${agent} من السبع للعقارات.\nلسه بتدوّر على شقة في الهضبة الوسطى؟ نزل عندنا شقق جديدة كتير، لو حابب أبعتلك اللي على قد طلبك قولّي.`;
export const unitText = (name: string, agent: string, units: Property[]) =>
  `أهلاً ${first(name)} 👋 معاك ${agent} من السبع للعقارات.\nنزلت عندنا ${units.length > 1 ? 'شقق شبه' : 'شقة شبه'} اللي كنت بتدوّر عليه:\n` +
  units.map((p) => `• ${p.code} — ${(p as any).area || ''}م · ${Number((p as any).price || 0).toLocaleString('en-US')} ج\n  https://elsab3.com/?code=${encodeURIComponent(p.code)}`).join('\n') +
  `\nتحب أبعتلك صور أو نحدد معاينة؟`;

/* ---------- الحركة بين المسار والدفتر ---------- */
const note = (by: string, outcome: string, comment = '') => ({ at: Date.now(), by, outcome, comment, kind: 'note' });
const withAct = (l: Lead, e: any) => [e, ...(((l as any).activity || []) as any[])].slice(0, 80);

/** السيلز بيطلب نقله للدفتر — مستني موافقة الإدارة */
export const requestBook = (l: Lead, reason: string, by: string): Lead => ({
  ...l, bookRequest: { at: Date.now(), by, reason },
  activity: withAct(l, note(by, '📒 طلب نقل للدفتر', reason)),
} as any);

/** الإدارة وافقت (أو نقلته بنفسها) */
export const approveBook = (l: Lead, admin: string, reason?: string): Lead => {
  const rq = bookRequestOf(l);
  return {
    ...l,
    book: { at: Date.now(), by: rq?.by || admin, reason: reason || rq?.reason || 'الإدارة نقلته', approvedBy: admin },
    bookRequest: null,
    activity: withAct(l, note(admin, '📒 اتنقل للدفتر', reason || rq?.reason || '')),
  } as any;
};
export const rejectBook = (l: Lead, admin: string): Lead => ({
  ...l, bookRequest: null,
  activity: withAct(l, note(admin, '📒 اترفض نقله للدفتر — يفضل في المتابعة')),
} as any);

/** «نزّله متابعة»: يرجع كارت بميعاد */
export const returnFromBook = (l: Lead, at: number, label: string, by: string): Lead => ({
  ...l,
  book: null, bookRequest: null,
  status: l.status === 'lost' ? 'contacted' : l.status,
  nextActionAt: at, followUpScheduledAt: label, followUpStatus: 'pending',
  activity: withAct(l, { at: Date.now(), by, outcome: '📒 رجع من الدفتر للمتابعة', comment: `الميعاد: ${label}`, nextAt: at }),
} as any);

/** تراجع: الرسالة ماتبعتتش (اتدّاس بالغلط) */
export const unmarkGreeted = (l: Lead, by: string): Lead => ({
  ...l, bookGreetedAt: null,
  activity: withAct(l, note(by, '↩️ الرسالة اتلغت — ماتبعتتش')),
} as any);
const cairoDayOf = (t: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date(t));
/** اتبعتله النهارده؟ */
export const greetedToday = (t?: number | null) => !!t && cairoDayOf(t) === cairoDayOf(Date.now());

/** رسالة الشهر اتبعتت */
export const markGreeted = (l: Lead, by: string, what = '👋 رسالة الشهر اتبعتت'): Lead => ({
  ...l, bookGreetedAt: Date.now(),
  activity: withAct(l, note(by, what)),
} as any);
