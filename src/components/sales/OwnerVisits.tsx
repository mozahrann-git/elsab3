import React, { useEffect, useState } from 'react';
import { StaffVisitDay, subscribeVisits, PLACE_LABEL } from '../../services/staffVisits';

/* «دخول الأونر» — للأدمن بس. لو مفيش صلاحية قراءة الكارت مابيظهرش أصلاً. */
const dayLabel = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString('ar-EG', { weekday: 'long', day: 'numeric', month: 'short' });
const ago = (t: number) => {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 2) return 'دلوقتي';
  if (m < 60) return `من ${m} دقيقة`;
  const h = Math.round(m / 60);
  if (h < 24) return `من ${h} ساعة`;
  return `من ${Math.round(h / 24)} يوم`;
};

export const OwnerVisits: React.FC = () => {
  const [list, setList] = useState<StaffVisitDay[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => subscribeVisits('company_owner', setList, () => setFailed(true)), []);
  if (failed) return null;
  const last = list?.[0];
  const week = (list || []).filter((v) => Date.now() - new Date(`${v.day}T12:00:00`).getTime() < 7 * 864e5);
  return (
    <div className="bg-white border border-[#ECE8DF] rounded-2xl p-4 space-y-2">
      <button onClick={() => setOpen((v) => !v)} className="w-full flex items-center justify-between gap-2 text-right">
        <span className="font-bold text-sm">👁 دخول الأونر</span>
        <span className="text-xs text-[#6B665C]">
          {!list ? 'بيحمّل…' : !last ? 'مادخلش من ساعة ما السجل اشتغل' : `آخر دخول ${ago(last.last)} · ${week.length} يوم الأسبوع ده`}
        </span>
      </button>
      {open && list && list.length > 0 && (
        <div className="space-y-1.5 pt-1">
          {list.map((v) => (
            <div key={v.id} className="rounded-xl bg-[#F6F4EF] px-3 py-2 text-xs">
              <p className="font-bold">{dayLabel(v.day)} · فتح {v.opens || 0} مرة · حوالي {Math.max(5, (v.pings || 0) * 5)} دقيقة</p>
              <p className="text-[#6B665C]">{(v.places || []).map((p) => PLACE_LABEL[p] || p).join('، ')}</p>
              {v.times?.length ? <p className="text-[#8C877D] text-[11px] mt-0.5">{v.times.join(' — ')}</p> : null}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
export default OwnerVisits;
