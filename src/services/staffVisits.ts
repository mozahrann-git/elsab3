import { doc, setDoc, increment, arrayUnion, collection, query, where, limit, onSnapshot } from 'firebase/firestore';
import { db, auth } from './firebaseService';
import { cairoDay } from './dailyTasks';

/*
  سجل دخول الأونر: كل يوم ليه ورقة واحدة —
  مواعيد الفتح، وآخر مرة، كام مرة فتح، فين، وتقريباً قد إيه (نبضة كل ٥ دقايق والصفحة قدامه).
  مفيش أي حاجة بتظهر عنده. القراءة للأدمن بس (من القواعد).
*/
export interface StaffVisitDay {
  id: string; uid: string; name: string; role: string; day: string;
  last: number; opens: number; pings: number; places: string[]; times?: string[];
}
export const PLACE_LABEL: Record<string, string> = { panel: 'لوحة الأونر', crm: 'الـ CRM', dashboard: 'لوحة الإدارة' };

const hhmm = (t: number) => new Date(t).toLocaleTimeString('ar-EG', { timeZone: 'Africa/Cairo', hour: 'numeric', minute: '2-digit' });

async function write(name: string, role: string, place: string, kind: 'open' | 'ping') {
  const uid = auth.currentUser?.uid;
  if (!uid) return;
  const now = Date.now();
  const day = cairoDay(now);
  try {
    await setDoc(doc(db, 'staff_visits', `${uid}_${day}`), {
      uid, name, role, day, last: now,
      ...(kind === 'open' ? { opens: increment(1), times: arrayUnion(`${hhmm(now)} · ${PLACE_LABEL[place] || place}`) } : { pings: increment(1) }),
      places: arrayUnion(place),
    }, { merge: true });
  } catch { /* سجل جانبي — مايوقفش حاجة */ }
}
export const trackOpen = (name: string, role: string, place: string) => write(name, role, place, 'open');
export const trackPing = (name: string, role: string, place: string) => write(name, role, place, 'ping');

export function subscribeVisits(role: string, cb: (l: StaffVisitDay[]) => void, onErr?: () => void) {
  return onSnapshot(
    /* من غير orderBy عشان مايحتاجش index — بنرتّب هنا */
    query(collection(db, 'staff_visits'), where('role', '==', role), limit(200)),
    (s) => cb(s.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as StaffVisitDay)).sort((a, b) => (b.last || 0) - (a.last || 0)).slice(0, 30)),
    () => onErr?.(),
  );
}
