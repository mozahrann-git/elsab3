import React, { lazy, useRef } from 'react';

/* أجزاء الموقع الكبيرة (الـ CRM، لوحة الإدارة، البوابات) بتتحمّل لما حد
   يفتحها بس — الزائر اللي داخل يتفرج على شقة مابيحمّلهاش خالص.

   لو اتعمل نشر جديد والصفحة مفتوحة من قبله، الملف القديم بيبقى اتشال
   من السيرفر. ساعتها بنعمل ريفرش مرة واحدة عشان ياخد النسخة الجديدة،
   بدل ما الشاشة تفضل فاضية. */
const RELOAD_KEY = 'elsab3_chunk_reload';

export function lazyPart<P = any>(loader: () => Promise<any>, name: string) {
  return lazy<React.ComponentType<P>>(() =>
    loader()
      .then((m) => {
        try { sessionStorage.removeItem(RELOAD_KEY); } catch { /* */ }
        return { default: m[name] };
      })
      .catch((err) => {
        let last = 0;
        try { last = Number(sessionStorage.getItem(RELOAD_KEY) || 0); } catch { /* */ }
        if (Date.now() - last > 60000) {
          try { sessionStorage.setItem(RELOAD_KEY, String(Date.now())); } catch { /* */ }
          window.location.reload();
          return new Promise<never>(() => { /* الصفحة بتعمل ريفرش */ });
        }
        throw err;
      }),
  );
}

/** بيفضل false لحد أول مرة الشاشة تتفتح، وبعدها true على طول
    (عشان الشاشة تفضل محتفظة بحالتها لما تتقفل وتتفتح تاني زي الأول) */
export function useOpenedOnce(open: boolean): boolean {
  const r = useRef(false);
  if (open) r.current = true;
  return r.current;
}

/** اللي بيبان ثانية لحد ما الجزء يتحمّل أول مرة */
export function PartLoading() {
  return (
    <div className="fixed inset-0 z-[300] flex items-center justify-center" style={{ background: 'rgba(23,21,15,0.35)' }}>
      <div className="flex items-center gap-2.5 rounded-full px-5 py-3 text-[13px] font-bold shadow-lg" style={{ background: '#F5F0E6', color: '#17150F' }}>
        <span className="inline-block w-4 h-4 rounded-full border-2 border-[#17150F] border-t-transparent animate-spin" />
        بيفتح…
      </div>
    </div>
  );
}
