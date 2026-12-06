export const DEFAULT_STUN_URL = 'stun:stun.l.google.com:19302';

export interface IceEnvOverrides {
  turnUrl?: string;
  turnUsername?: string;
  turnCredential?: string;
}

/**
 * Builds the `RTCConfiguration` used by Host and Guest `RTCPeerConnection`s.
 * Always includes default STUN (`stun:stun.l.google.com:19302`) and injects
 * optional TURN fallback credentials from `VITE_TURN_*` environment variables.
 */
export function buildIceConfiguration(
  overrides?: IceEnvOverrides
): RTCConfiguration {
  const iceServers: RTCIceServer[] = [{ urls: DEFAULT_STUN_URL }];

  const env =
    typeof import.meta !== 'undefined'
      ? (import.meta.env as Record<string, string | undefined> | undefined)
      : undefined;

  const turnUrl = (overrides?.turnUrl ?? env?.VITE_TURN_URL)?.trim();
  const turnUsername = (
    overrides?.turnUsername ?? env?.VITE_TURN_USERNAME
  )?.trim();
  const turnCredential = (
    overrides?.turnCredential ?? env?.VITE_TURN_CREDENTIAL
  )?.trim();

  if (turnUrl) {
    const turnServer: RTCIceServer = { urls: turnUrl };
    if (turnUsername) turnServer.username = turnUsername;
    if (turnCredential) turnServer.credential = turnCredential;
    iceServers.push(turnServer);
  }

  return {
    iceServers,
    iceCandidatePoolSize: 2,
  };
}
