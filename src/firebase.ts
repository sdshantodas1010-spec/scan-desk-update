import { initializeApp } from 'firebase/app';
import {
  Auth,
  browserLocalPersistence,
  browserPopupRedirectResolver,
  browserSessionPersistence,
  getAuth,
  GoogleAuthProvider,
  indexedDBLocalPersistence,
  initializeAuth,
  inMemoryPersistence,
  signInWithPopup,
  signOut,
  User,
} from 'firebase/auth';
import { doc, getDocFromServer, getFirestore } from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);

function createAuthInstance(): Auth {
  try {
    return initializeAuth(app, {
      persistence: [
        indexedDBLocalPersistence,
        browserLocalPersistence,
        browserSessionPersistence,
        inMemoryPersistence,
      ],
      popupRedirectResolver: browserPopupRedirectResolver,
    });
  } catch {
    return getAuth(app);
  }
}

export const auth: Auth = createAuthInstance();
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.includes('the client is offline')
    ) {
      console.error('Firestore offline: check Firebase configuration.');
    }
  }
}

testConnection();

let originAuthStatus: 'unknown' | 'authorized' | 'unauthorized' = 'unknown';

function isDomainMatched(
  hostname: string,
  protocol: string,
  expected: string
): boolean {
  if (!/^https?:/i.test(protocol)) return false;
  if (/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(expected)) {
    return hostname === expected;
  }
  const escaped = expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^(.+\\.${escaped}|${escaped})$`, 'i');
  return re.test(hostname);
}

async function prefetchOriginAuthorization(): Promise<void> {
  if (typeof window === 'undefined' || !firebaseConfig.apiKey) return;
  try {
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/projects?key=${encodeURIComponent(firebaseConfig.apiKey)}`
    );
    if (!res.ok) return;
    const data = (await res.json()) as { authorizedDomains?: string[] };
    if (!Array.isArray(data.authorizedDomains)) return;
    const { hostname, protocol } = window.location;
    const allowed = data.authorizedDomains.some((domain) =>
      isDomainMatched(hostname, protocol, domain)
    );
    originAuthStatus = allowed ? 'authorized' : 'unauthorized';
  } catch {
    // Keep 'unknown' if offline or request blocked
  }
}

if (typeof window !== 'undefined') {
  void prefetchOriginAuthorization();
}

let activeSignInPromise: Promise<User> | null = null;
let activePopupRaceReject: ((err: Error) => void) | null = null;

function isPopupAssertionError(reason: unknown): reason is Error {
  return (
    reason instanceof Error &&
    reason.message.includes('Pending promise was never set')
  );
}

if (typeof window !== 'undefined') {
  const guardKey = '__scandesk_fb_popup_guard__';
  const win = window as unknown as Record<string, unknown>;
  if (!win[guardKey]) {
    win[guardKey] = true;
    window.addEventListener('unhandledrejection', (event) => {
      if (isPopupAssertionError(event.reason)) {
        event.preventDefault();
        if (activePopupRaceReject) {
          const rejectFn = activePopupRaceReject;
          activePopupRaceReject = null;
          rejectFn(event.reason);
        }
      }
    });
  }
}

export function formatFirebaseAuthError(error: unknown): {
  message: string;
  isUserCancelled: boolean;
} {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code || '')
      : '';
  const rawMessage = error instanceof Error ? error.message : String(error || '');
  const host = typeof window !== 'undefined' ? window.location.hostname : '';

  if (
    code === 'auth/popup-closed-by-user' ||
    code === 'auth/cancelled-popup-request'
  ) {
    return {
      message: 'Google sign-in was cancelled before completion.',
      isUserCancelled: true,
    };
  }
  if (code === 'auth/popup-blocked') {
    return {
      message:
        'Sign-in popup was blocked by your browser. Allow popups for this site and try again.',
      isUserCancelled: false,
    };
  }
  if (
    code === 'auth/unauthorized-domain' ||
    rawMessage.includes('auth/unauthorized-domain')
  ) {
    return {
      message: `Domain "${host}" is not authorized for Google Sign-In on Firebase project "${firebaseConfig.projectId}". Re-provision Firebase for this app or authorize the domain in Firebase Console.`,
      isUserCancelled: false,
    };
  }
  if (
    code === 'auth/web-storage-unsupported' ||
    rawMessage.includes('web-storage-unsupported')
  ) {
    return {
      message:
        'Browser storage is restricted inside this embedded frame. Open the app in a full browser tab to sign in with Google.',
      isUserCancelled: false,
    };
  }
  if (rawMessage.includes('Pending promise was never set')) {
    return {
      message:
        'Google sign-in popup was interrupted before domain verification finished. Please try again or open in a dedicated tab.',
      isUserCancelled: false,
    };
  }
  return {
    message: rawMessage || 'Google sign-in failed. Please try again.',
    isUserCancelled: false,
  };
}

export async function signInWithGoogle(): Promise<User> {
  if (activeSignInPromise) {
    return activeSignInPromise;
  }

  if (typeof window !== 'undefined' && originAuthStatus === 'unauthorized') {
    const err = new Error(
      `auth/unauthorized-domain: Domain "${window.location.hostname}" is not authorized for Firebase project "${firebaseConfig.projectId}".`
    ) as Error & { code?: string };
    err.code = 'auth/unauthorized-domain';
    throw err;
  }

  activeSignInPromise = new Promise<User>((resolve, reject) => {
    activePopupRaceReject = (raceErr) => reject(raceErr);
    signInWithPopup(auth, googleProvider)
      .then((cred) => resolve(cred.user))
      .catch((err) => reject(err));
  }).finally(() => {
    activePopupRaceReject = null;
    activeSignInPromise = null;
  });

  return activeSignInPromise;
}

export async function signOutAccount(): Promise<void> {
  await signOut(auth);
}
