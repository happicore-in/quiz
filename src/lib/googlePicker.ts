import { FIREBASE_PROJECT_NUMBER, firebaseConfig } from './firebase.ts';

export interface PickedGoogleDoc {
  id: string;
  name: string;
  url: string;
  mimeType: string;
}

interface GooglePickerDocument {
  id: string;
  name: string;
  url?: string;
  mimeType?: string;
}

interface GooglePickerResponse {
  action: string;
  docs?: GooglePickerDocument[];
}

interface GooglePickerWindow extends Window {
  gapi?: {
    load: (api: string, opts: { callback: () => void; onerror?: () => void }) => void;
  };
  google?: {
    picker?: {
      ViewId: {
        DOCS: string;
        DOCUMENTS: string;
      };
      Action: {
        PICKED: string;
        CANCEL: string;
      };
      DocsView: new (viewId: string) => {
        setMimeTypes: (mimeTypes: string) => unknown;
        setIncludeFolders: (include: boolean) => unknown;
      };
      PickerBuilder: new () => {
        addView: (view: unknown) => unknown;
        setAppId?: (appId: string) => unknown;
        setDeveloperKey?: (developerKey: string) => unknown;
        setOAuthToken: (token: string) => unknown;
        setCallback: (cb: (data: GooglePickerResponse) => void) => unknown;
        setOrigin: (origin: string) => unknown;
        setTitle: (title: string) => unknown;
        build: () => { setVisible: (visible: boolean) => void };
      };
    };
  };
}

let pickerLoaderPromise: Promise<void> | null = null;

function ensureGooglePickerLoaded(): Promise<void> {
  if (pickerLoaderPromise) return pickerLoaderPromise;

  pickerLoaderPromise = new Promise<void>((resolve, reject) => {
    const win = window as unknown as GooglePickerWindow;

    const loadPickerModule = () => {
      if (win.google?.picker) {
        resolve();
        return;
      }
      if (!win.gapi?.load) {
        pickerLoaderPromise = null;
        reject(new Error('Google API loader did not initialize properly.'));
        return;
      }
      win.gapi.load('picker', {
        callback: () => resolve(),
        onerror: () => {
          pickerLoaderPromise = null;
          reject(new Error('Failed to load Google Drive Picker.'));
        },
      });
    };

    if (win.gapi) {
      loadPickerModule();
      return;
    }

    const existingScript = document.querySelector<HTMLScriptElement>(
      'script[src="https://apis.google.com/js/api.js"]'
    );
    if (existingScript) {
      existingScript.addEventListener('load', loadPickerModule, { once: true });
      existingScript.addEventListener(
        'error',
        () => {
          pickerLoaderPromise = null;
          reject(new Error('Unable to load Google APIs script. Check your network connection.'));
        },
        { once: true }
      );
      return;
    }

    const script = document.createElement('script');
    script.src = 'https://apis.google.com/js/api.js';
    script.async = true;
    script.defer = true;
    script.onload = loadPickerModule;
    script.onerror = () => {
      pickerLoaderPromise = null;
      reject(new Error('Unable to load Google APIs script. Check your network connection.'));
    };
    document.head.appendChild(script);
  });

  return pickerLoaderPromise;
}

export async function openGoogleDocsPicker(accessToken: string): Promise<PickedGoogleDoc | null> {
  if (!accessToken) {
    throw new Error('Connect your Google account before opening Google Picker.');
  }

  await ensureGooglePickerLoaded();

  const win = window as unknown as GooglePickerWindow;
  const pickerApi = win.google?.picker;
  if (!pickerApi) {
    throw new Error('Google Picker is unavailable right now. You can paste the Google Doc link instead.');
  }

  const pickerOrigin =
    window.location.ancestorOrigins && window.location.ancestorOrigins.length > 0
      ? window.location.ancestorOrigins[window.location.ancestorOrigins.length - 1]
      : window.location.origin;

  return new Promise<PickedGoogleDoc | null>((resolve) => {
    const docsView = new pickerApi.DocsView(pickerApi.ViewId.DOCS);
    docsView.setMimeTypes('application/vnd.google-apps.document');
    docsView.setIncludeFolders(true);

    const builder = new pickerApi.PickerBuilder();
    builder.addView(docsView);
    // Bind Picker explicitly to GCP project quiz-754ff (project number 384905498523) for drive.file grants
    if (typeof builder.setAppId === 'function') {
      builder.setAppId(FIREBASE_PROJECT_NUMBER);
    }
    if (firebaseConfig.apiKey && typeof builder.setDeveloperKey === 'function') {
      builder.setDeveloperKey(firebaseConfig.apiKey);
    }
    builder.setOAuthToken(accessToken);
    builder.setOrigin(pickerOrigin);
    builder.setTitle('Select a Google Doc with Quiz Questions');
    builder.setCallback((data: GooglePickerResponse) => {
      if (data.action === pickerApi.Action.PICKED && data.docs && data.docs.length > 0) {
        const picked = data.docs[0];
        resolve({
          id: picked.id,
          name: picked.name || 'Google Doc',
          url: picked.url || `https://docs.google.com/document/d/${picked.id}/edit`,
          mimeType: picked.mimeType || 'application/vnd.google-apps.document',
        });
      } else if (data.action === pickerApi.Action.CANCEL) {
        resolve(null);
      }
    });

    const picker = builder.build();
    picker.setVisible(true);
  });
}
