import { initializeApp, getApps, getApp } from 'firebase/app';
import { 
  getFirestore, 
  initializeFirestore,
  setLogLevel,
  collection, 
  doc, 
  getDoc, 
  getDocFromServer,
  getDocs, 
  setDoc, 
  deleteDoc, 
  onSnapshot, 
  writeBatch,
  updateDoc,
  runTransaction,
  deleteField,
  increment,
  persistentLocalCache,
  persistentMultipleTabManager,
  serverTimestamp
} from 'firebase/firestore';
import { firestoreSafeMode } from '../utils/firestoreRecovery';
import { 
  getAuth, 
  signInWithEmailAndPassword, 
  createUserWithEmailAndPassword, 
  signInAnonymously,
  signOut, 
  onAuthStateChanged,
  EmailAuthProvider,
  reauthenticateWithCredential,
  updatePassword,
  initializeAuth,
  inMemoryPersistence,
  User as FirebaseUser
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import { buildLeadPatch } from './leadSync';
import { Property, SalesAgent, Lead, OwnerSubmission, OwnerPrivateDetails, BrokerProfile, ViewingRequest, ViewingFeedback, ClosedDeal } from '../types';
import { ensureUploaded } from './mediaStorage';

// Suppress benign internal network retry logs
try {
  setLogLevel('silent');
} catch {
  // ignore
}

// Initialize Firebase App instance
const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApp();
export const firebaseApp = app;

// Initialize Firebase Auth
export const auth = getAuth(app);

// Ensure a valid authenticated Firebase Auth session exists at all times
export async function ensureAuth(): Promise<FirebaseUser | null> {
  // لازم نستنى Firebase يرجّع الجلسة المحفوظة الأول (بعد الـ refresh)،
  // وإلا هيعمل دخول مجهول فوق جلسة الأدمن ويخرّجه
  await auth.authStateReady();
  if (auth.currentUser) return auth.currentUser;
  try {
    const cred = await signInAnonymously(auth);
    return cred.user;
  } catch (err) {
    return null;
  }
}

// Automatically initiate non-blocking auth initialization
ensureAuth().catch(() => {});

// Initialize Firestore with robust connection settings and specific databaseId if configured
/*
  الكاش المحلي — أكبر توفير في قراءات Firestore.

  من غيره: كل مرة أي حد يفتح الموقع، التطبيق بيعيد تحميل كل المستندات
  من السيرفر من الصفر. ٣٣٢ شقة × كل فتحة × كل زائر. وده اللي وصّلنا
  لـ٤٤ ألف قراءة في اليوم من ٥٠ ألف.

  معاه: المستندات بتتخزن على الجهاز، والفتحة الجاية Firestore بيجيب
  اللي اتغيّر بس. الفتحة التانية بتنزل من ٣٣٢ قراءة لقراءات معدودة.

  persistentMultipleTabManager: عشان لو فتح أكتر من تاب، الكاش يتشارك
  بينهم بدل ما كل تاب يعمل نسخته.
  لو المتصفح رفض (الوضع الخاص مثلاً) بنرجع للإعدادات العادية — الموقع
  بيشتغل عادي، بس من غير التوفير.
*/
export const db = (() => {
  const baseSettings = {
    experimentalForceLongPolling: true,
    ignoreUndefinedProperties: true,
  };
  try {
    /* لو Firestore انهار مرتين على الجهاز ده قريب، بنشتغل من غير الكاش المحلي كام يوم */
    if (firestoreSafeMode()) throw new Error('safe mode');
    const cached = {
      ...baseSettings,
      localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
    };
    return firebaseConfig.firestoreDatabaseId
      ? initializeFirestore(app, cached, firebaseConfig.firestoreDatabaseId)
      : initializeFirestore(app, cached);
  } catch {
    // المتصفح مش سامح بالتخزين — بنكمّل من غير كاش
  }
  try {
    const firestoreSettings = baseSettings;
    if (firebaseConfig.firestoreDatabaseId) {
      return initializeFirestore(app, firestoreSettings, firebaseConfig.firestoreDatabaseId);
    }
    return initializeFirestore(app, firestoreSettings);
  } catch (e) {
    return firebaseConfig.firestoreDatabaseId 
      ? getFirestore(app, firebaseConfig.firestoreDatabaseId)
      : getFirestore(app);
  }
})();

// Connectivity check with graceful offline support
export async function testFirestoreConnection(): Promise<boolean> {
  try {
    const testDocRef = doc(db, 'site_config', 'connection_test');
    const docSnap = await getDoc(testDocRef);
    return docSnap.exists() || true;
  } catch (error: any) {
    if (error?.code === 'unavailable' || (error instanceof Error && error.message.includes('offline'))) {
      // Operating in offline/cached mode
      return false;
    }
    return false;
  }
}

// ==========================================
// FIREBASE AUTHENTICATION (STAFF & ADMIN)
// ==========================================

export async function signInStaff(email: string, password: string): Promise<FirebaseUser> {
  // دخول حقيقي بس: الحسابات بتتعمل من Firebase Console، مفيش إنشاء تلقائي
  const userCredential = await signInWithEmailAndPassword(auth, email.trim().toLowerCase(), password.trim());
  return userCredential.user;
}

/** دور الموظف من staff_access/{email}: 'admin' أو 'sales' أو null */
export async function getStaffRole(email?: string | null): Promise<'admin' | 'sales' | null> {
  if (!email) return null;
  try {
    const snap = await getDoc(doc(db, 'staff_access', email.trim().toLowerCase()));
    if (!snap.exists()) return null;
    const role = (snap.data() as any).role;
    return role === 'admin' || role === 'sales' ? role : null;
  } catch (err) {
    console.warn('[Auth] role lookup failed:', err);
    return null;
  }
}

/* نفس اللي فوق، بس بتفرّق بين «الحساب مش موظف» و«القراية نفسها فشلت».
   قبل كده أي فشل في القراية (النت، أو Firestore معلّق) كان بيتحسب «مش موظف»
   فالسيلز يطلع برا لوحده أو يتقاله «الحساب مش متفعّل» وهو متفعّل.
   بنجرّب ٣ مرات (آخرها من السيرفر مباشرة) قبل ما نقول فشلت. */
export async function getStaffRoleSafe(email?: string | null): Promise<{ role: 'admin' | 'sales' | null; failed: boolean; code?: string }> {
  if (!email) return { role: null, failed: false };
  const ref = doc(db, 'staff_access', email.trim().toLowerCase());
  let lastErr: any = null;
  for (let i = 0; i < 3; i++) {
    try {
      const snap = i < 2 ? await getDoc(ref) : await getDocFromServer(ref);
      if (!snap.exists()) return { role: null, failed: false };
      const role = (snap.data() as any).role;
      return { role: role === 'admin' || role === 'sales' ? role : null, failed: false };
    } catch (err: any) {
      lastErr = err;
      console.warn('[Auth] role lookup attempt failed:', err?.code || err);
      await new Promise((r) => setTimeout(r, 700 * (i + 1)));
    }
  }
  return { role: null, failed: true, code: String(lastErr?.code || lastErr?.message || 'unknown').slice(0, 60) };
}

/** بيانات الحساب كاملة من staff_access: الدور + ربطه بالبروكر أو بوحدات المالك */
export interface StaffAccess {
  email: string;
  role: 'admin' | 'sales' | 'broker' | 'owner' | 'coordinator' | 'company_owner' | 'marketing' | 'disabled' | null;
  name?: string;
  brokerId?: string;          // للبروكر: ID ملفه في brokers
  propertyCodes?: string[];   // للمالك: أكواد وحداته
  /* سيلز معيّن ليه حق تعديل الشقق وإضافة الصور والفيديو
     زي الأدمن. الأدمن هو اللي بيدّيها من شاشة الحسابات. */
  canEditProperties?: boolean;
}

export async function getStaffAccess(email?: string | null): Promise<StaffAccess | null> {
  if (!email) return null;
  const key = email.trim().toLowerCase();
  try {
    const snap = await getDoc(doc(db, 'staff_access', key));
    if (!snap.exists()) return null;
    const d = snap.data() as any;
    const codes = Array.isArray(d.propertyCodes)
      ? d.propertyCodes
      : typeof d.propertyCodes === 'string'
        ? d.propertyCodes.split(',').map((c: string) => c.trim()).filter(Boolean)
        : [];
    return {
      email: key, role: d.role ?? null, name: d.name, brokerId: d.brokerId,
      propertyCodes: codes, canEditProperties: d.canEditProperties === true,
    };
  } catch (err) {
    console.warn('[Auth] access lookup failed:', err);
    return null;
  }
}

/** بيرجّع الزائر لحالة "مجهول" بعد خروج الموظف */
export async function signOutToGuest(): Promise<void> {
  await signOut(auth);
  await ensureAuth().catch(() => {});
}

/** تأكيد باسوورد الأدمن الحالي من Firebase قبل العمليات الخطيرة (زي مسح كل الشقق) */
export async function verifyCurrentPassword(password: string): Promise<boolean> {
  const user = auth.currentUser;
  if (!user || !user.email || user.isAnonymous) return false;
  try {
    await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, password.trim()));
    return true;
  } catch {
    return false;
  }
}

export async function createStaffAuthAccount(email: string, password: string): Promise<FirebaseUser> {
  const cleanEmail = email.trim().toLowerCase();
  const cleanPass = password.trim();
  const userCredential = await createUserWithEmailAndPassword(auth, cleanEmail, cleanPass);
  return userCredential.user;
}

export async function signOutStaff(): Promise<void> {
  await signOut(auth);
}

export function subscribeToStaffAuth(callback: (user: FirebaseUser | null) => void): () => void {
  return onAuthStateChanged(auth, callback);
}

/**
 * Recursively cleans an object by stripping undefined keys, which are not allowed by Firestore setDoc/updateDoc.
 */
export function cleanFirestoreData<T>(obj: T): T {
  if (obj === null || obj === undefined) {
    return obj;
  }
  if (Array.isArray(obj)) {
    return obj
      .filter((item) => item !== undefined)
      .map((item) => cleanFirestoreData(item)) as unknown as T;
  }
  if (typeof obj === 'object' && !(obj instanceof Date)) {
    const cleaned: Record<string, any> = {};
    for (const [key, value] of Object.entries(obj)) {
      if (value !== undefined) {
        cleaned[key] = cleanFirestoreData(value);
      }
    }
    return cleaned as T;
  }
  return obj;
}

export function isQuotaExceededError(error: unknown): boolean {
  if (!error) return false;
  const str = typeof error === 'string' ? error : (error as any)?.message || String(error);
  return (
    str.includes('Quota limit exceeded') ||
    str.includes('Quota exceeded') ||
    str.includes('resource-exhausted') ||
    str.includes('RESOURCE_EXHAUSTED') ||
    str.includes('Free daily read units per project')
  );
}

// ==========================================
// 1. PROPERTIES REPOSITORY (الـعـقـارات والمـشـاريـع)
// ==========================================

export async function fetchAllPropertiesFromDb(): Promise<Property[]> {
  try {
    const propertiesCol = collection(db, 'properties');
    const snapshot = await getDocs(propertiesCol);
    const properties: Property[] = [];
    snapshot.forEach((docSnap) => {
      properties.push(docSnap.data() as Property);
    });
    return properties;
  } catch (error) {
    if (isQuotaExceededError(error)) {
      console.warn('[Firebase] Quota limit reached while fetching properties. Using local fallback cache.');
    } else {
      console.warn('[Firebase] Error fetching properties:', error);
    }
    return [];
  }
}

/*
  اشتراك الشقق — بيصلّح نفسه.

  البق اللي كان واقف: لما الاتصال بيقع (نت فصل، أو الكوتة اليومية خلصت)،
  الاشتراك كان بيموت نهائياً، والتطبيق بيرجع للنسخة المحفوظة على الجهاز
  ويفضل عليها طول الجلسة. فالسيلز تمسح الإدارة ١٥٠ شقة وهي لسه شايفة ٣٠٦
  — مش لأن جهازها قديم، لأن الاشتراك بتاعها مات من ساعات ومحدش عرف.

  دلوقتي بيحاول تاني: ١٠ ثواني، وبتكبر لحد دقيقتين لو فضل واقع.
  وأول ما يرجع، بيجيب القايمة الصح والمهلة بترجع لأولها.
*/
/*
  ===========================================================================
  غلاف واحد لكل الاشتراكات.

  بيحل مشكلتين مع بعض:
  1) لما الاتصال يقع (نت، كوتة)، onSnapshot بيموت نهائياً والشاشة بتفضل
     على بيانات قديمة من غير ما حد يعرف. بنعيد الاتصال بمهلة بتكبر.
  2) خطأ الصلاحية (زائر مش مسجّل بيحاول يقرا بيانات الموظفين) عمره ما
     هينجح. إعادة المحاولة عليه استهلاك قراءات من غير أي فايدة —
     فبنوقف فوراً.
  ===========================================================================
*/
function liveListen(
  target: any,
  onNext: (snap: any) => void,
  onFail?: (error: unknown, isQuota: boolean) => void,
  label = '',
): () => void {
  let stopped = false;
  let unsub: null | (() => void) = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let wait = 10000;

  const start = () => {
    if (stopped) return;
    if (unsub) { try { unsub(); } catch { /* */ } unsub = null; }
    unsub = onSnapshot(target, (snap: any) => {
      wait = 10000;
      onNext(snap);
    }, (error: any) => {
      const isQuota = isQuotaExceededError(error);
      if (onFail) onFail(error, isQuota);
      if (stopped) return;
      const code = error?.code;
      if (code === 'permission-denied' || code === 'unauthenticated') {
        console.warn(`[Firebase] ${label}: مفيش صلاحية — مش هنعيد المحاولة`);
        return;
      }
      console.warn(`[Firebase] ${label} ${isQuota ? 'الكوتة خلصت' : 'الاشتراك وقع'}:`, code || error,
        '— هنحاول تاني بعد', wait / 1000, 'ث');
      timer = setTimeout(start, wait);
      wait = Math.min(wait * 2, 120000);
    });
  };
  start();

  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    if (unsub) unsub();
  };
}

export function subscribeToProperties(
  onUpdate: (properties: Property[]) => void,
  onError?: (error: unknown, isQuota: boolean) => void
): () => void {
  const propertiesCol = collection(db, 'properties');
  let stopped = false;
  let unsub: null | (() => void) = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let wait = 10000;

  const start = () => {
    if (stopped) return;
    if (unsub) { try { unsub(); } catch { /* */ } unsub = null; }
    unsub = onSnapshot(propertiesCol, (snapshot) => {
      wait = 10000;
      const properties: Property[] = [];
      snapshot.forEach((docSnap) => {
        /* مستندات مش شقق: زرار فحص الصلاحيات القديم كتب مستند
           اسمه _perm_check هنا عشان يختبر الكتابة، فظهر في
           لوحة الإدارة كوحدة فاضية كلها صفر. أي مستند اسمه
           بيبدأ بـ "_" أو مالوش كود ولا سعر مش شقة. */
        if (docSnap.id.startsWith('_')) return;
        const d = docSnap.data() as Property;
        if (!d || (!d.code && !Number(d.price))) return;
        properties.push(d);
      });
      onUpdate(properties);
    }, (error) => {
      const isQuota = isQuotaExceededError(error);
      if (isQuota) {
        console.warn('[Firebase] Free daily read quota limit reached on properties. Operating in cached mode.');
      } else {
        console.warn('[Firebase] Subscription notice on properties:', error);
      }
      if (onError) onError(error, isQuota);
      if (stopped) return;
      // خطأ صلاحية مش هينجح أبداً — إعادة المحاولة عليه استهلاك خالص
      if (error?.code === 'permission-denied' || error?.code === 'unauthenticated') return;
      /* الكوتة بتتصفّر بالساعة، والنت بيرجع. فبنفضل نحاول — بس بالراحة. */
      timer = setTimeout(start, wait);
      wait = Math.min(wait * 2, 120000);
    });
  };
  start();

  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    if (unsub) unsub();
  };
}

export async function savePropertyToDb(property: Property): Promise<void> {
  try {
    await ensureAuth();
    const propertyDoc = doc(db, 'properties', property.id);
    let propertyToSave = { ...property };
    
    // Ensure images array is explicitly present
    if (propertyToSave.images && propertyToSave.images.length > 0) {
      // أي صورة لسه base64 بترفع على Storage ونخزن الرابط بس
      const uploaded = await Promise.all(
        propertyToSave.images.map(img => ensureUploaded(img, 'properties', property.id))
      );
      propertyToSave.images = uploaded.filter(img => Boolean(img && img.trim()));
    } else {
      propertyToSave.images = [];
    }

    // Ensure videoUrl is clean string
    // الفيديو كمان بيترفع على Storage بدل ما يتحط في المستند
    propertyToSave.videoUrl = await ensureUploaded(propertyToSave.videoUrl || '', 'videos', property.id);

    // Extract sensitive owner details for the private subcollection
    const ownerName = propertyToSave.ownerName;
    const ownerPhone = propertyToSave.ownerPhone;
    
    // Delete from public document to conform with strict security rules:
    delete (propertyToSave as any).ownerName;
    delete (propertyToSave as any).ownerPhone;

    const sanitizedData = cleanFirestoreData(propertyToSave);
    // Overwrite document cleanly so deleted fields/images don't linger
    await setDoc(propertyDoc, sanitizedData);

    // Save private owner details strictly into properties/{id}/private/owner
    if (ownerName || ownerPhone) {
      try {
        const privateOwnerDoc = doc(db, 'properties', property.id, 'private', 'owner');
        await setDoc(
          privateOwnerDoc, 
          cleanFirestoreData({
            ownerName: ownerName || 'المالك المباشر',
            ownerPhone: ownerPhone || '',
            updatedAt: new Date().toISOString()
          })
        );
      } catch (privErr) {
        console.warn('[Firebase] Notice saving private owner subcollection:', privErr);
      }
    }
  } catch (error) {
    console.error('[Firebase] Error saving property to Cloud Database:', error);
    throw error;
  }
}

export async function fetchPropertyOwnerDetails(propertyId: string): Promise<OwnerPrivateDetails | null> {
  try {
    const privateOwnerDoc = doc(db, 'properties', propertyId, 'private', 'owner');
    const snapshot = await getDoc(privateOwnerDoc);
    if (snapshot.exists()) {
      return snapshot.data() as OwnerPrivateDetails;
    }
    return null;
  } catch (error) {
    console.warn('[Firebase] Could not fetch private owner details (staff access only):', error);
    return null;
  }
}

export async function deletePropertyFromDb(propertyId: string): Promise<void> {
  try {
    await ensureAuth();
    const propertyDoc = doc(db, 'properties', propertyId);
    await deleteDoc(propertyDoc);

    try {
      const privateOwnerDoc = doc(db, 'properties', propertyId, 'private', 'owner');
      await deleteDoc(privateOwnerDoc);
    } catch {
      // ignore
    }
  } catch (error) {
    console.error('[Firebase] Error deleting property:', error);
    throw error;
  }
}

export async function clearAllPropertiesFromDb(): Promise<void> {
  try {
    await ensureAuth();
    const propertiesCol = collection(db, 'properties');
    const snapshot = await getDocs(propertiesCol);
    const docs = snapshot.docs;
    if (docs.length === 0) {
      console.log('[Firebase] No properties to delete, collection is already empty.');
      return;
    }
    // Firestore batch limit is 500 ops per commit
    for (let i = 0; i < docs.length; i += 400) {
      const batch = writeBatch(db);
      const chunk = docs.slice(i, i + 400);
      for (const docSnap of chunk) {
        batch.delete(docSnap.ref);
      }
      await batch.commit();
    }
    console.log(`[Firebase] Successfully deleted ${docs.length} properties from Firestore.`);
  } catch (error) {
    console.error('[Firebase] Error clearing all properties from database:', error);
    throw error;
  }
}

export async function seedPropertiesToDb(initialProperties: Property[]): Promise<void> {
  try {
    await ensureAuth();
    for (let i = 0; i < initialProperties.length; i += 300) {
      const chunk = initialProperties.slice(i, i + 300);
      const batch = writeBatch(db);
      for (const prop of chunk) {
        const docRef = doc(db, 'properties', prop.id);
        const toSave = { ...prop };
        delete (toSave as any).ownerName;
        delete (toSave as any).ownerPhone;
        const sanitized = cleanFirestoreData(toSave);
        batch.set(docRef, sanitized, { merge: true });
      }
      await batch.commit();
    }
    console.log('[Firebase] Successfully seeded properties into Firestore.');
  } catch (error) {
    console.error('[Firebase] Error seeding properties:', error);
  }
}

// ==========================================
// 2. SALES AGENTS REPOSITORY (فـريـق الـمـبـيـعـات والـحـسـابـات)
// ==========================================

export async function fetchSalesAgentsFromDb(): Promise<SalesAgent[]> {
  try {
    const agentsCol = collection(db, 'sales_agents');
    const snapshot = await getDocs(agentsCol);
    const agents: SalesAgent[] = [];
    snapshot.forEach((docSnap) => {
      const data = docSnap.data();
      delete (data as any).password;
      agents.push(data as SalesAgent);
    });
    return agents;
  } catch (error) {
    console.error('[Firebase] Error fetching sales agents:', error);
    return [];
  }
}

export function subscribeToSalesAgents(
  onUpdate: (agents: SalesAgent[]) => void,
  onError?: (error: unknown, isQuota: boolean) => void
): () => void {
  const agentsCol = collection(db, 'sales_agents');
  return liveListen(agentsCol, (snapshot: any) => {
    const agents: SalesAgent[] = [];
    snapshot.forEach((docSnap: any) => {
      const data = docSnap.data();
      delete (data as any).password;
      agents.push(data as SalesAgent);
    });
    onUpdate(agents);
  }, onError, '');
}

export async function saveSalesAgentToDb(agent: SalesAgent): Promise<void> {
  try {
    await ensureAuth();
    const agentDoc = doc(db, 'sales_agents', agent.id);
    const agentData = { ...agent };
    delete (agentData as any).password;
    const sanitized = cleanFirestoreData(agentData);
    await setDoc(agentDoc, sanitized, { merge: true });
    // صلاحية الدخول: أي موظف مبيعات مضاف من الأدمن بياخد دور sales
    if (agent.email) {
      // بتنجح بس لو اللي بيحفظ أدمن، ولو موظف بيحدّث إحصائياته بتتجاهل بهدوء
      try {
        const key = agent.email.trim().toLowerCase();
        const existing = await getDoc(doc(db, 'staff_access', key));
        if (!existing.exists() || (existing.data() as any).role !== 'admin') {
          await setDoc(doc(db, 'staff_access', key), { role: agent.isActive === false ? 'disabled' : 'sales', name: agent.name || '' }, { merge: true });
        }
      } catch {
        /* مش أدمن */
      }
    }
  } catch (error) {
    console.warn('[Firebase] Notice saving sales agent to cloud database:', error);
    // Cache locally
    try {
      const raw = localStorage.getItem('lion_sales_agents');
      const list: SalesAgent[] = raw ? JSON.parse(raw) : [];
      const updated = list.map(a => a.id === agent.id ? agent : a);
      if (!updated.some(a => a.id === agent.id)) updated.push(agent);
      localStorage.setItem('lion_sales_agents', JSON.stringify(updated));
    } catch {
      // ignore
    }
  }
}

/**
 * بيخلّي الداتابيز مطابقة للقايمة دي بالظبط: بيكتب اللي فيها،
 * وبيمسح اللي اتشال منها.
 *
 * ده كان بق حقيقي: زرار الحذف في الأدمن كان بيشيل السيلز من القايمة
 * ويكتب الباقي بس — ومستند المحذوف بيفضل مكانه في الداتابيز،
 * فالاشتراك الحي بيرجّعه تاني على طول. عشان كده مكانش بيتمسح خالص.
 */
export async function syncSalesAgentsToDb(agents: SalesAgent[]): Promise<void> {
  await ensureAuth();
  const keep = new Set(agents.map((a) => a.id));

  const snap = await getDocs(collection(db, 'sales_agents'));
  const batch = writeBatch(db);

  snap.forEach((d) => { if (!keep.has(d.id)) batch.delete(d.ref); });

  for (const agent of agents) {
    const agentData: any = { ...agent };
    delete agentData.password;
    batch.set(doc(db, 'sales_agents', agent.id), cleanFirestoreData(agentData), { merge: true });
  }

  await batch.commit();

  // الكاش المحلي كمان — لو فضل فيه المحذوف هيرجع من تاني تحميل
  try {
    localStorage.setItem('lion_sales_agents', JSON.stringify(agents));
  } catch { /* الوضع الخاص */ }
}

export async function seedSalesAgentsToDb(initialAgents: SalesAgent[]): Promise<void> {
  try {
    await ensureAuth();
    const batch = writeBatch(db);
    for (const agent of initialAgents) {
      const docRef = doc(db, 'sales_agents', agent.id);
      const agentData = { ...agent };
      delete (agentData as any).password;
      const sanitized = cleanFirestoreData(agentData);
      batch.set(docRef, sanitized, { merge: true });
    }
    await batch.commit();
  } catch (error) {
    console.warn('[Firebase] Notice seeding sales agents batch:', error);
  }
}

// ==========================================
// 3. CRM LEADS REPOSITORY (الـعـمـلاء والـصـفـقـات)
// ==========================================

export async function fetchCrmLeadsFromDb(): Promise<Lead[]> {
  try {
    const leadsCol = collection(db, 'crm_leads');
    const snapshot = await getDocs(leadsCol);
    const leads: Lead[] = [];
    snapshot.forEach((docSnap) => {
      const l = asLead(docSnap.id, docSnap.data());
      if (l) leads.push(l);
    });
    return leads;
  } catch (error) {
    if (isQuotaExceededError(error)) {
      console.warn('[Firebase] Quota limit reached while fetching CRM leads.');
    } else {
      console.warn('[Firebase] Error fetching crm leads:', error);
    }
    return [];
  }
}

/* مستند عميل ناقص (مثلاً اتكتب فيه تعديل بعد ما العميل اتمسح، فاتعمل
   مستند فيه الحقول اللي اتعدلت بس من غير id ولا اسم) كان بيوقّع الـ CRM
   كله بـ «Cannot read properties of undefined (reading 'startsWith')».
   الـ id بياخده من اسم المستند، والمستند اللي مالوش اسم ولا رقم بيتساب. */
function asLead(docId: string, d: any): Lead | null {
  if (!d || typeof d !== 'object') return null;
  if (!d.name && !d.phone) return null;
  return { ...d, id: d.id || docId, name: d.name || 'من غير اسم', phone: d.phone || '' } as Lead;
}

export function subscribeToCrmLeads(
  onUpdate: (leads: Lead[]) => void,
  onError?: (error: unknown, isQuota: boolean) => void
): () => void {
  const leadsCol = collection(db, 'crm_leads');
  /* العميل اللي ماتغيّرش بيفضل نفس الأوبجكت — فالشاشة مابتعيدش حساب
     الـ٥٠٠ عميل كلهم عشان واحد بس اتنقل */
  let prev = new Map<string, Lead>();
  return liveListen(leadsCol, (snapshot: any) => {
    let changed: Set<string> | null = null;
    try { changed = new Set(snapshot.docChanges().map((c: any) => c.doc.id)); } catch { changed = null; }
    const next = new Map<string, Lead>();
    const leads: Lead[] = [];
    snapshot.forEach((docSnap: any) => {
      const old = changed && !changed.has(docSnap.id) ? prev.get(docSnap.id) : undefined;
      const l = old || asLead(docSnap.id, docSnap.data());
      if (l) { leads.push(l); next.set(docSnap.id, l); }
    });
    prev = next;
    onUpdate(leads);
  }, onError, '');
}

/** إضافة عميل جديد — الغلط بيطلع لفوق. saveLeadToDb كانت بتبلعه وتحفظ
    في المتصفح، فالعميل يبان عند السيلز وماوصلش للسيرفر خالص. */
export async function addLeadToDb(lead: Lead): Promise<void> {
  await ensureAuth();
  await setDoc(doc(db, 'crm_leads', lead.id), cleanFirestoreData(lead), { merge: true });
}

export async function saveLeadToDb(lead: Lead): Promise<void> {
  try {
    await ensureAuth();
    const leadDoc = doc(db, 'crm_leads', lead.id);
    const sanitized = cleanFirestoreData(lead);
    await setDoc(leadDoc, sanitized, { merge: true });
  } catch (error) {
    console.warn('[Firebase] Notice saving CRM lead to cloud database:', error);
    // Cache locally to ensure seamless offline CRM flow
    try {
      const raw = localStorage.getItem('lion_crm_leads');
      const list: Lead[] = raw ? JSON.parse(raw) : [];
      const updated = list.map(l => l.id === lead.id ? lead : l);
      if (!updated.some(l => l.id === lead.id)) updated.unshift(lead);
      localStorage.setItem('lion_crm_leads', JSON.stringify(updated));
    } catch {
      // ignore
    }
  }
}

/**
 * بيحفظ تعديلات الليد من غير ما يمسح شغل حد تاني.
 *
 * بدل ما نكتب الليد كامل (وده كان بيرجّع نسخة قديمة فوق الجديدة لما
 * اتنين يشتغلوا في نفس الوقت)، بنقرا اللي على السيرفر جوّه ترانزاكشن،
 * وبنكتب اللي اتغيّر عندنا بس، والنشاط بيتدمج من الطرفين.
 */
export async function saveLeadMerged(lead: Lead, prev?: Lead | null): Promise<void> {
  await ensureAuth();
  const ref = doc(db, 'crm_leads', lead.id);
  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      const server = snap.exists() ? (snap.data() as Partial<Lead>) : null;
      const patch = buildLeadPatch(lead, prev, server);
      tx.set(ref, cleanFirestoreData(patch), { merge: true });
    });
  } catch (err: any) {
    /* الترانزاكشن بيفشل لو النت ضعيف أو مقطوع لحظة (لازم يقرا من
       السيرفر الأول). ساعتها الأكشن كان بيضيع ويرجع زي ما كان.
       دلوقتي بنكتب اللي اتغيّر بس كتابة عادية — دي Firestore بيحفظها
       ويبعتها أول ما النت يرجع. الرفض من الصلاحيات بيطلع لفوق زي ما هو. */
    if (err?.code === 'permission-denied') throw err;
    const patch = buildLeadPatch(lead, prev, (prev as Partial<Lead>) || null);
    await setDoc(ref, cleanFirestoreData(patch), { merge: true });
  }
  /* مفيش catch هنا بقصد.

     كان فيه catch بيبلع الغلط ويحفظ في المتصفح بدل الداتابيز. النتيجة:
     السيلز يغيّر ميعاد متابعة، يشوفه على شاشته، والكتابة تكون اترفضت —
     فالتعديل عايش على جهازه هو بس وبقية الفريق شايفين القديم للأبد،
     ومحدش عارف إن في حاجة فشلت.

     دلوقتي الغلط بيطلع لفوق، والواجهة بتقول إن التعديل مااتحفظش. */
}

export async function updateLeadInDb(leadId: string, updates: Partial<Lead>): Promise<void> {
  try {
    await ensureAuth();
    const leadDoc = doc(db, 'crm_leads', leadId);
    const sanitized = cleanFirestoreData(updates);
    await setDoc(leadDoc, sanitized, { merge: true });
  } catch (error) {
    console.warn('[Firebase] Notice updating CRM lead in cloud database:', error);
    // Cache locally
    try {
      const raw = localStorage.getItem('lion_crm_leads');
      const list: Lead[] = raw ? JSON.parse(raw) : [];
      const updated = list.map(l => l.id === leadId ? { ...l, ...updates } : l);
      localStorage.setItem('lion_crm_leads', JSON.stringify(updated));
    } catch {
      // ignore
    }
  }
}

export async function seedCrmLeadsToDb(initialLeads: Lead[]): Promise<void> {
  try {
    const batch = writeBatch(db);
    for (const lead of initialLeads) {
      const docRef = doc(db, 'crm_leads', lead.id);
      const sanitized = cleanFirestoreData(lead);
      batch.set(docRef, sanitized, { merge: true });
    }
    await batch.commit();
    console.log('[Firebase] Successfully seeded CRM leads into Firestore.');
  } catch (error) {
    if (isQuotaExceededError(error)) {
      console.warn('[Firebase] Quota limit reached while seeding CRM leads.');
    } else {
      console.warn('[Firebase] Notice seeding CRM leads:', error);
    }
  }
}

// ==========================================
// 4. SITE CONFIG & BANNER (إعـدادات الـمـوقـع والـبـانـر والـفـوتـر)
// ==========================================

export interface FooterConfig {
  branchAddress?: string;
  workingHours?: string;
  aboutText?: string;
  phone?: string;
  whatsapp?: string;
  copyrightText?: string;
  tagline?: string;
}

export interface SiteConfig {
  bannerUrl?: string;
  logoUrl?: string;
  footerConfig?: FooterConfig;
}

export async function fetchSiteConfigFromDb(): Promise<SiteConfig | null> {
  try {
    const configDoc = doc(db, 'site_config', 'global');
    const snap = await getDoc(configDoc);
    if (snap.exists()) {
      return snap.data() as SiteConfig;
    }
    return null;
  } catch (error) {
    return null;
  }
}

// ---------- الصفقات المقفولة: اتنقلت من المتصفح لـ Firestore ----------
export function subscribeToClosedDeals(
  onUpdate: (deals: ClosedDeal[]) => void,
  onError?: (error: unknown, isQuota: boolean) => void
): () => void {
  const col = collection(db, 'closed_deals');
  return liveListen(col, (snapshot: any) => {
    const deals: ClosedDeal[] = [];
    snapshot.forEach((docSnap: any) => deals.push(docSnap.data() as ClosedDeal));
    // الأحدث الأول
    deals.sort((a, b) => String(b.closedDate || '').localeCompare(String(a.closedDate || '')));
    onUpdate(deals);
  }, onError, '');
}

export async function saveClosedDealToDb(deal: ClosedDeal): Promise<void> {
  await ensureAuth();
  await setDoc(doc(db, 'closed_deals', deal.id), cleanFirestoreData(deal), { merge: true });
}

export async function deleteClosedDealFromDb(dealId: string): Promise<void> {
  await ensureAuth();
  await deleteDoc(doc(db, 'closed_deals', dealId));
}

/** ترحيل لمرة واحدة: أي صفقات لسه متخزنة في المتصفح بتتنقل للسحابة وبعدين تتمسح من المتصفح */
export async function migrateLocalClosedDeals(): Promise<number> {
  let moved = 0;
  try {
    const raw = localStorage.getItem('lion_closed_deals_v2');
    if (!raw) return 0;
    const list: ClosedDeal[] = JSON.parse(raw);
    if (!Array.isArray(list) || list.length === 0) { localStorage.removeItem('lion_closed_deals_v2'); return 0; }
    for (const d of list) {
      if (!d || !d.id) continue;
      await saveClosedDealToDb(d);
      moved += 1;
    }
    localStorage.removeItem('lion_closed_deals_v2');
    console.info(`[Firebase] اتنقل ${moved} صفقة مقفولة من المتصفح للسحابة`);
  } catch (err) {
    console.warn('[Firebase] الترحيل مش قادر يكمّل، البيانات لسه في المتصفح:', err);
  }
  return moved;
}

export function subscribeToSiteConfig(
  onUpdate: (config: SiteConfig) => void,
  onError?: (error: unknown, isQuota: boolean) => void
): () => void {
  const configDoc = doc(db, 'site_config', 'global');
  return liveListen(configDoc, (snap: any) => {
    if (snap.exists()) {
      onUpdate(snap.data() as SiteConfig);
    }
  }, onError, '');
}

export async function saveSiteBannerToDb(bannerUrl: string): Promise<void> {
  try {
    const configDoc = doc(db, 'site_config', 'global');
    // البانر بيترفع على Cloudinary، وFirestore بيخزن الرابط بس
    const sanitized = cleanFirestoreData({ bannerUrl: await ensureUploaded(bannerUrl, 'branding', 'banner') });
    await setDoc(configDoc, sanitized, { merge: true });
  } catch (error) {
    console.error('[Firebase] Error saving site banner:', error);
    throw error;
  }
}

export async function saveSiteLogoToDb(logoUrl: string): Promise<void> {
  try {
    const configDoc = doc(db, 'site_config', 'global');
    const sanitized = cleanFirestoreData({ logoUrl: await ensureUploaded(logoUrl, 'branding', 'logo') });
    await setDoc(configDoc, sanitized, { merge: true });
  } catch (error) {
    console.error('[Firebase] Error saving site logo:', error);
    throw error;
  }
}

export async function saveSiteFooterConfigToDb(footerConfig: FooterConfig): Promise<void> {
  try {
    const configDoc = doc(db, 'site_config', 'global');
    const sanitized = cleanFirestoreData({ footerConfig });
    await setDoc(configDoc, sanitized, { merge: true });
  } catch (error) {
    console.error('[Firebase] Error saving site footer config:', error);
    throw error;
  }
}

// ==========================================
// 5. OWNER SUBMISSIONS (طـلـبـات الـمـلّاك)
// ==========================================

export async function fetchOwnerSubmissionsFromDb(): Promise<OwnerSubmission[]> {
  try {
    const col = collection(db, 'owner_submissions');
    const snapshot = await getDocs(col);
    const submissions: OwnerSubmission[] = [];
    snapshot.forEach((docSnap) => {
      submissions.push(docSnap.data() as OwnerSubmission);
    });
    return submissions;
  } catch (error) {
    return [];
  }
}

export function subscribeToOwnerSubmissions(
  onUpdate: (submissions: OwnerSubmission[]) => void,
  onError?: (error: unknown, isQuota: boolean) => void
): () => void {
  const col = collection(db, 'owner_submissions');
  return liveListen(col, (snapshot: any) => {
    const submissions: OwnerSubmission[] = [];
    snapshot.forEach((docSnap: any) => {
      submissions.push(docSnap.data() as OwnerSubmission);
    });
    onUpdate(submissions);
  }, onError, '');
}

/** مسح طلب مالك نهائياً من السحابة */
export async function deleteOwnerSubmissionFromDb(submissionId: string): Promise<void> {
  await ensureAuth();
  await deleteDoc(doc(db, 'owner_submissions', submissionId));
}

export async function saveOwnerSubmissionToDb(submission: OwnerSubmission): Promise<void> {
  try {
    const docRef = doc(db, 'owner_submissions', submission.id);
    let subToSave = { ...submission };

    if (subToSave.images && subToSave.images.length > 0) {
      const uploaded = await Promise.all(
        subToSave.images.map(img => ensureUploaded(img, 'owner_submissions', submission.id))
      );
      subToSave.images = uploaded.filter(img => Boolean(img && img.trim()));
    }

    const sanitized = cleanFirestoreData(subToSave);
    await setDoc(docRef, sanitized, { merge: true });
  } catch (error) {
    console.error('[Firebase] Error saving owner submission:', error);
    throw error;
  }
}

// ==========================================
// 6. BROKER & VIEWING REQUESTS (بوابة البروكر)
// ==========================================

export async function saveViewingRequestToDb(request: ViewingRequest): Promise<void> {
  try {
    await ensureAuth();
    const docRef = doc(db, 'viewing_requests', request.id);
    const sanitized = cleanFirestoreData(request);
    await setDoc(docRef, sanitized, { merge: true });
  } catch (error) {
    console.warn('[Firebase] Notice saving viewing request:', error);
    // Cache locally
    try {
      const raw = localStorage.getItem('lion_viewing_requests');
      const list: ViewingRequest[] = raw ? JSON.parse(raw) : [];
      const updated = list.filter(r => r.id !== request.id);
      updated.unshift(request);
      localStorage.setItem('lion_viewing_requests', JSON.stringify(updated));
    } catch {
      // ignore
    }
  }
}

export async function updateViewingRequestInDb(id: string, updates: Partial<ViewingRequest>): Promise<void> {
  try {
    await ensureAuth();
    const docRef = doc(db, 'viewing_requests', id);
    const sanitized = cleanFirestoreData(updates);
    await setDoc(docRef, sanitized, { merge: true });
  } catch (error) {
    console.warn('[Firebase] Notice updating viewing request:', error);
    try {
      const raw = localStorage.getItem('lion_viewing_requests');
      const list: ViewingRequest[] = raw ? JSON.parse(raw) : [];
      const updated = list.map(r => r.id === id ? { ...r, ...updates } : r);
      localStorage.setItem('lion_viewing_requests', JSON.stringify(updated));
    } catch {
      // ignore
    }
  }
}

export function subscribeToViewingRequests(
  brokerId: string | null,
  onUpdate: (requests: ViewingRequest[]) => void,
  onError?: (error: unknown, isQuota: boolean) => void
): () => void {
  const col = collection(db, 'viewing_requests');
  return liveListen(col, (snapshot: any) => {
    const list: ViewingRequest[] = [];
    snapshot.forEach((docSnap: any) => {
      const data = docSnap.data() as ViewingRequest;
      // If brokerId is provided, filter for that broker
      if (!brokerId || data.brokerId === brokerId) {
        list.push(data);
      }
    });
    // Sort newest first
    list.sort((a, b) => (b.createdAtTimestamp || 0) - (a.createdAtTimestamp || 0));
    onUpdate(list);
  }, onError, '');
}

export async function saveViewingFeedbackToDb(feedback: ViewingFeedback): Promise<void> {
  try {
    await ensureAuth();
    const docRef = doc(db, 'viewing_feedbacks', feedback.id);
    const sanitized = cleanFirestoreData(feedback);
    await setDoc(docRef, sanitized, { merge: true });
  } catch (error) {
    console.warn('[Firebase] Notice saving viewing feedback:', error);
    try {
      const raw = localStorage.getItem('lion_viewing_feedbacks');
      const list: ViewingFeedback[] = raw ? JSON.parse(raw) : [];
      const updated = list.filter(f => f.id !== feedback.id);
      updated.unshift(feedback);
      localStorage.setItem('lion_viewing_feedbacks', JSON.stringify(updated));
    } catch {
      // ignore
    }
  }
}

export function subscribeToViewingFeedbacks(
  onUpdate: (feedbacks: ViewingFeedback[]) => void,
  onError?: (error: unknown, isQuota: boolean) => void
): () => void {
  const col = collection(db, 'viewing_feedbacks');
  return liveListen(col, (snapshot: any) => {
    const list: ViewingFeedback[] = [];
    snapshot.forEach((docSnap: any) => {
      list.push(docSnap.data() as ViewingFeedback);
    });
    onUpdate(list);
  }, onError, '');
}

export async function saveBrokerProfileToDb(profile: BrokerProfile): Promise<void> {
  try {
    await ensureAuth();
    const docRef = doc(db, 'brokers', profile.id);
    const sanitized = cleanFirestoreData(profile);
    await setDoc(docRef, sanitized, { merge: true });
  } catch (error) {
    console.warn('[Firebase] Notice saving broker profile:', error);
    try {
      localStorage.setItem(`lion_broker_profile_${profile.id}`, JSON.stringify(profile));
    } catch {
      // ignore
    }
  }
}

export function subscribeToBrokers(
  onUpdate: (brokers: BrokerProfile[]) => void,
  onError?: (error: unknown, isQuota: boolean) => void
): () => void {
  const col = collection(db, 'brokers');
  return liveListen(col, (snapshot: any) => {
    const list: BrokerProfile[] = [];
    snapshot.forEach((docSnap: any) => {
      list.push(docSnap.data() as BrokerProfile);
    });
    onUpdate(list);
  }, onError, '');
}

export async function seedBrokersToDb(brokers: BrokerProfile[]): Promise<void> {
  try {
    await ensureAuth();
    for (const b of brokers) {
      const docRef = doc(db, 'brokers', b.id);
      await setDoc(docRef, cleanFirestoreData(b), { merge: true });
    }
  } catch (err) {
    console.warn('[Firebase] Notice seeding brokers:', err);
  }
}

export async function deleteBrokerFromDb(brokerId: string): Promise<void> {
  try {
    await ensureAuth();
    const docRef = doc(db, 'brokers', brokerId);
    await deleteDoc(docRef);
  } catch (err) {
    console.warn('[Firebase] Notice deleting broker from db:', err);
  }
}

export function subscribeToBrokerProfile(
  brokerId: string,
  onUpdate: (profile: BrokerProfile | null) => void
): () => void {
  const docRef = doc(db, 'brokers', brokerId);
  return liveListen(docRef, (docSnap: any) => {
    if (docSnap.exists()) {
      onUpdate(docSnap.data() as BrokerProfile);
    } else {
      onUpdate(null);
    }
  }, undefined, '');
}

export async function savePropertyPrivateOwner(
  propertyId: string,
  details: { ownerName: string; ownerPhone: string; brokerId?: string }
): Promise<void> {
  try {
    await ensureAuth();
    const privateRef = doc(db, 'properties', propertyId, 'private', 'owner');
    const sanitized = cleanFirestoreData(details);
    await setDoc(privateRef, sanitized, { merge: true });
  } catch (error) {
    console.warn('[Firebase] Notice saving private owner details:', error);
  }
}

/*
  عدّاد النقرات — زيادة ذرية على السيرفر.

  البق اللي كان بيضيّع الأرقام: كل نقرة كانت بتنادي savePropertyToDb
  وتكتب مستند الشقة كله من ذاكرة المتصفح. يعني زائرين يفتحوا نفس الشقة
  في نفس الوقت: الاتنين قرأوا views=5، الاتنين كتبوا 6 — فمشاهدة ضاعت.
  ومع عشرات الزوار، معظم الزيادات بتضيع. عشان كده "إجمالي المشاهدات 1".

  increment() بتتحسب على السيرفر نفسه، فمستحيل زيادتين يمسحوا بعض.
  وبنكتب الحقل ده بس — مش المستند كله بصوره.
*/
export async function bumpPropertyClick(
  propertyId: string,
  type: 'whatsapp' | 'call' | 'views' | 'favorites',
): Promise<void> {
  await ensureAuth();
  await updateDoc(doc(db, 'properties', propertyId), {
    [`clicks.${type}`]: increment(1),
  });
}

/** بصمات صور الشقة — بتستخدم في كشف الشقة المعروضة مرتين */
export async function savePropertyImageHashes(propertyId: string, hashes: string[]): Promise<void> {
  await ensureAuth();
  await updateDoc(doc(db, 'properties', propertyId), { imageHashes: hashes });
}

/** بيشيل اسم المالك ورقمه من مستند الشقة العام (اللي الدنيا كلها بتقراه) */
export async function stripPublicOwnerContact(propertyId: string): Promise<void> {
  await ensureAuth();
  await updateDoc(doc(db, 'properties', propertyId), {
    ownerName: deleteField(),
    ownerPhone: deleteField(),
  });
}

export async function fetchPropertyPrivateOwner(
  propertyId: string
): Promise<{ ownerName?: string; ownerPhone?: string; brokerId?: string } | null> {
  try {
    await ensureAuth();
    const privateRef = doc(db, 'properties', propertyId, 'private', 'owner');
    const snap = await getDoc(privateRef);
    if (snap.exists()) {
      return snap.data() as { ownerName?: string; ownerPhone?: string; brokerId?: string };
    }
    return null;
  } catch (error) {
    console.warn('[Firebase] Notice fetching private owner details:', error);
    return null;
  }
}

// ==========================================
// إدارة الحسابات (الأدمن بيعمل الحساب ويحدد الباسوورد، وصاحبه يقدر يغيّره)
// ==========================================

export type AccountRole = 'admin' | 'sales' | 'broker' | 'owner' | 'coordinator' | 'company_owner' | 'marketing' | 'disabled';

export interface AccountRecord {
  email: string;
  role: AccountRole;
  name?: string;
  password?: string;          // بيشوفه الأدمن وصاحب الحساب بس (قواعد Firestore)
  brokerId?: string;
  propertyCodes?: string[] | string;
  phone?: string;
  commission?: string;         // نسبة العمولة المتفق عليها مع المالك
  /* سيلز ليه حق تعديل الشقق وإضافة الصور والفيديو زي الأدمن */
  canEditProperties?: boolean;
  updatedAt?: string;
}

/* تطبيق Firebase تاني في الخلفية: بيعمل/يعدّل حسابات الناس من غير ما يطلّع الأدمن من حسابه */
let _secondaryAuth: ReturnType<typeof getAuth> | null = null;
function secondaryAuth() {
  if (_secondaryAuth) return _secondaryAuth;
  const secondary = getApps().find((a) => a.name === 'accounts-manager') || initializeApp(firebaseConfig, 'accounts-manager');
  try {
    _secondaryAuth = initializeAuth(secondary, { persistence: inMemoryPersistence });
  } catch {
    _secondaryAuth = getAuth(secondary);
  }
  return _secondaryAuth;
}

export function subscribeToAccounts(onUpdate: (list: AccountRecord[]) => void, onError?: (e: unknown) => void): () => void {
  return liveListen(collection(db, 'staff_access'), (snap: any) => {
    const list: AccountRecord[] = [];
    snap.forEach((d: any) => list.push({ email: d.id, ...(d.data() as any) }));
    list.sort((a, b) => (a.role || '').localeCompare(b.role || '') || a.email.localeCompare(b.email));
    onUpdate(list);
  }, onError, '');
}

/** مسح حساب من الصلاحيات. ملاحظة: بيمنعه من الدخول، وحساب Firebase Auth نفسه بيتشال من Console. */
export async function deleteAccount(email: string): Promise<void> {
  const key = (email || '').trim().toLowerCase();
  if (!key) throw new Error('مفيش إيميل');
  await ensureAuth();
  await deleteDoc(doc(db, 'staff_access', key));
}

/**
 * يعمل حساب جديد أو يغيّر باسوورد حساب موجود، ويحفظ الدور والربط في staff_access.
 * لتغيير باسوورد حساب موجود لازم الباسوورد القديم يكون محفوظ عندنا.
 */
export async function saveAccount(rec: AccountRecord, previousPassword?: string): Promise<void> {
  const email = rec.email.trim().toLowerCase();
  const password = (rec.password || '').trim();
  if (!email) throw new Error('اكتب الإيميل');
  if (password && password.length < 6) throw new Error('الباسوورد لازم 6 حروف أو أكتر');

  if (password && password !== (previousPassword || '')) {
    const sAuth = secondaryAuth();
    try {
      await createUserWithEmailAndPassword(sAuth, email, password);
    } catch (err: any) {
      const code = err?.code || '';
      if (!code.includes('email-already-in-use')) {
        if (code.includes('operation-not-allowed') || code.includes('admin-restricted')) {
          throw new Error('فعّل "Enable create (sign-up)" من Firebase ← Authentication ← Settings');
        }
        throw err;
      }
      // الحساب موجود: نغيّر الباسوورد بالقديم المحفوظ
      if (!previousPassword) {
        throw new Error('الحساب موجود في Firebase ومش معانا باسووردُه القديم. امسحه من Authentication واعمله تاني من هنا.');
      }
      let cred;
      try {
        cred = await signInWithEmailAndPassword(sAuth, email, previousPassword);
      } catch (e: any) {
        const c = e?.code || '';
        if (c.includes('wrong-password') || c.includes('invalid-credential') || c.includes('invalid-login')) {
          /* الباسوورد المحفوظ عندنا مش هو الحقيقي — الغلط ده كان بيطلع
             رسالة إنجليزي مالهاش معنى، والباسوورد مايتغيّرش */
          throw new Error('الباسوورد القديم المحفوظ عندنا للحساب ده مش هو اللي شغال فعلاً (اتغيّر من برّه أو قبل ما نحفظه). الحل: صاحب الحساب يدخل ويغيّره بنفسه من «غيّر الباسوورد»، أو امسح الحساب من Firebase ← Authentication واعمله تاني من هنا.');
        }
        if (c.includes('too-many-requests')) throw new Error('محاولات كتير على الحساب ده — استنى ربع ساعة وجرّب تاني');
        if (c.includes('network')) throw new Error('النت قاطع — جرّب تاني');
        throw e;
      }
      await updatePassword(cred.user, password);
    } finally {
      await signOut(sAuth).catch(() => {});
    }
  }

  const authChanged = !!password && password !== (previousPassword || '');
  const codes = Array.isArray(rec.propertyCodes)
    ? rec.propertyCodes
    : (rec.propertyCodes || '').split(',').map((c) => c.trim()).filter(Boolean);
  try {
    await setDoc(doc(db, 'staff_access', email), cleanFirestoreData({
      role: rec.role,
      name: rec.name || '',
      password: password || previousPassword || '',
      /* البق اللي كان بيخلي كل البروكرز شخص واحد:
         لو الخانة اتسابت فاضية، كان بيتحفظ brokerId = '' لكل بروكر.
         فحسين '' ومصطفى '' — والفلتر p.brokerId === access.brokerId بيطابقهم،
         فمصطفى بيفتح بوابته ويلاقي وحدات حسين.
         دلوقتي لو فاضية، بناخد اسم المستخدم من الإيميل — ودي فريدة بطبيعتها
         لأن الإيميل نفسه هو مفتاح المستند. مستحيل يطلع فاضي تاني. */
      brokerId: rec.role === 'broker'
        ? (String(rec.brokerId || '').trim() || email.split('@')[0])
        : '',
      propertyCodes: rec.role === 'owner' ? codes : [],
      /* حق تعديل الشقق — للسيلز بس. أي دور تاني بيترجع false
         عشان ما تفضلش شغالة لو الحساب اتحوّل لدور تاني. */
      canEditProperties: rec.role === 'sales' ? rec.canEditProperties === true : false,
      phone: rec.phone || '',
      ...(rec.commission ? { commission: rec.commission } : {}),
      updatedAt: new Date().toISOString(),
    }), { merge: true });
  } catch (e: any) {
    /* الباسوورد اتغيّر في الدخول بس ماتحفظش عندنا — لازم الأدمن يعرف،
       وإلا المرة الجاية هيحاول بالقديم ويفشل */
    if (authChanged) throw new Error(`الباسوورد اتغيّر وصاحب الحساب يقدر يدخل بيه، بس ماتحفظش في قايمة الحسابات (${e?.code || e?.message || ''}). اكتبه عندك.`);
    throw e;
  }
}

/** إيقاف الحساب (مش بيمسحه من Firebase، بس بيشيل صلاحياته) */
export async function disableAccount(email: string): Promise<void> {
  await setDoc(doc(db, 'staff_access', email.trim().toLowerCase()), { role: 'disabled', updatedAt: new Date().toISOString() }, { merge: true });
}

/** صاحب الحساب بيغيّر باسووردُه بنفسه */
export async function changeMyPassword(currentPassword: string, newPassword: string): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.email || user.isAnonymous) throw new Error('لازم تكون داخل بحسابك');
  if (newPassword.trim().length < 6) throw new Error('الباسوورد الجديد لازم 6 حروف أو أكتر');
  try {
    await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, currentPassword.trim()));
  } catch (e: any) {
    const c = e?.code || '';
    if (c.includes('too-many-requests')) throw new Error('محاولات كتير — استنى ربع ساعة وجرّب تاني');
    if (c.includes('network')) throw new Error('النت قاطع — جرّب تاني');
    throw new Error('الباسوورد الحالي غلط');
  }
  await updatePassword(user, newPassword.trim());
  // نحدّث النسخة اللي الأدمن بيشوفها
  /* كان بيفشل في صمت — فالإدارة تفضل شايفة القديم، ولما تيجي تغيّر
     الباسوورد بعد كده يطلع خطأ لأنها بتجرّب بالقديم */
  try {
    await updateDoc(doc(db, 'staff_access', user.email.toLowerCase()), { password: newPassword.trim(), updatedAt: new Date().toISOString() });
  } catch (e: any) {
    throw new Error(`الباسوورد اتغيّر وتقدر تدخل بيه، بس الإدارة مش هتشوفه متحدّث (${e?.code || 'خطأ'}). بلّغ الإدارة بالجديد.`);
  }
}

/* ---------- مسح الحسابات والليدات ---------- */

export async function deleteSalesAgentFromDb(agentId: string): Promise<void> {
  await deleteDoc(doc(db, 'sales_agents', agentId));
}

export async function deleteLeadFromDb(leadId: string): Promise<void> {
  await deleteDoc(doc(db, 'crm_leads', leadId));
}
