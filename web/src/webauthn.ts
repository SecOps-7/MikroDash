// Passkeys in the browser (#175): the JSON the server sends, as the
// ArrayBuffers navigator.credentials wants, and the credential it returns, as
// JSON the server can read.
//
// ── WRITTEN OUT RATHER THAN parseCreationOptionsFromJSON ────────────────────
//
// The browsers' own JSON helpers (`PublicKeyCredential.parseCreationOptions-
// FromJSON`, `credential.toJSON()`) are recent, and a browser without them
// would fail with "not a function" in the middle of signing in. The handful of
// fields that are binary are converted here, which works everywhere passkeys do.
//
// Shared by the login page (its own bundle) and My Account.

type Json = Record<string, unknown>;

export function b64uToBuf(s: string): ArrayBuffer {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

export function bufToB64u(buf: ArrayBuffer | null): string {
  if (!buf) return '';
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Whether this page can use passkeys at all. */
export function passkeysPossible(): boolean {
  return typeof window !== 'undefined' && !!window.isSecureContext &&
    typeof window.PublicKeyCredential === 'function' &&
    !!navigator.credentials;
}

function descriptors(list: unknown): PublicKeyCredentialDescriptor[] | undefined {
  if (!Array.isArray(list)) return undefined;
  return list.map((d: Json) => ({ ...d, id: b64uToBuf(String(d.id)) }) as PublicKeyCredentialDescriptor);
}

/** The server's creation options, ready for navigator.credentials.create. */
export function creationOptions(pk: Json): PublicKeyCredentialCreationOptions {
  const user = pk.user as Json;
  return {
    ...pk,
    challenge: b64uToBuf(String(pk.challenge)),
    user: { ...user, id: b64uToBuf(String(user.id)) },
    excludeCredentials: descriptors(pk.excludeCredentials),
  } as unknown as PublicKeyCredentialCreationOptions;
}

/** The server's request options, ready for navigator.credentials.get. */
export function requestOptions(pk: Json): PublicKeyCredentialRequestOptions {
  return {
    ...pk,
    challenge: b64uToBuf(String(pk.challenge)),
    allowCredentials: descriptors(pk.allowCredentials),
  } as unknown as PublicKeyCredentialRequestOptions;
}

/** A new credential, as JSON for the server. */
export function attestationJSON(c: PublicKeyCredential): Json {
  const r = c.response as AuthenticatorAttestationResponse;
  const transports = typeof r.getTransports === 'function' ? r.getTransports() : [];
  return {
    id: c.id, rawId: bufToB64u(c.rawId), type: c.type,
    response: {
      clientDataJSON: bufToB64u(r.clientDataJSON),
      attestationObject: bufToB64u(r.attestationObject),
      transports,
    },
  };
}

/** A signed challenge, as JSON for the server. */
export function assertionJSON(c: PublicKeyCredential): Json {
  const r = c.response as AuthenticatorAssertionResponse;
  return {
    id: c.id, rawId: bufToB64u(c.rawId), type: c.type,
    response: {
      clientDataJSON: bufToB64u(r.clientDataJSON),
      authenticatorData: bufToB64u(r.authenticatorData),
      signature: bufToB64u(r.signature),
      userHandle: bufToB64u(r.userHandle),
    },
  };
}

/**
 * Why the browser's passkey prompt failed, as a kind and a detail rather than a
 * sentence: the sign-in page (public catalog) and the account page (full
 * catalog) each say it in their own catalog.
 */
export function passkeyFailure(e: unknown): { kind: 'cancelled' | 'exists' | 'other'; detail: string } {
  const name = (e as { name?: string })?.name;
  if (name === 'NotAllowedError') return { kind: 'cancelled', detail: '' };
  if (name === 'InvalidStateError') return { kind: 'exists', detail: '' };
  return { kind: 'other', detail: String((e as Error)?.message || e) };
}

/** What to say when the browser's passkey prompt fails (English; the account
 *  page's own text until it is converted - the sign-in page uses passkeyFailure). */
export function passkeyError(e: unknown): string {
  const f = passkeyFailure(e);
  if (f.kind === 'cancelled') return 'The passkey prompt was cancelled or timed out.';
  if (f.kind === 'exists') return 'That passkey is already on your account.';
  return 'The passkey could not be used: ' + f.detail;
}
