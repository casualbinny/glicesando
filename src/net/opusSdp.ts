const MIN_OPUS_BITRATE = 128000;
const MAX_OPUS_BITRATE = 256000;
const DEFAULT_OPUS_BITRATE = 160000;

/**
 * Patches an SDP payload so every `opus/48000/2` payload type negotiates
 * music-quality stereo Opus with FEC enabled and DTX disabled.
 *
 * Apply to BOTH the Host's local offer (before `setLocalDescription`) and
 * the Guest's local answer / Host's remote answer, because Chromium checks
 * the remote SDP's `stereo=1` flag before enabling stereo Opus encoding.
 */
export function optimizeOpusSdp(
  sdp: string,
  maxAverageBitrate = DEFAULT_OPUS_BITRATE
): string {
  if (!sdp) return sdp;

  const bitrate = Math.round(
    Math.max(
      MIN_OPUS_BITRATE,
      Math.min(
        MAX_OPUS_BITRATE,
        Number.isFinite(maxAverageBitrate)
          ? maxAverageBitrate
          : DEFAULT_OPUS_BITRATE
      )
    )
  );

  const lineEnding = sdp.includes('\r\n') ? '\r\n' : '\n';
  const hadTrailingNewline = sdp.endsWith(lineEnding);
  const lines = sdp.split(/\r?\n/);
  if (hadTrailingNewline && lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }

  // Locate all payload types mapped to opus/48000/2
  const opusPayloadTypes: string[] = [];
  const rtpmapRegex = /^a=rtpmap:(\d+)\s+opus\/48000\/2\b/i;

  for (const line of lines) {
    const match = rtpmapRegex.exec(line);
    if (match && !opusPayloadTypes.includes(match[1])) {
      opusPayloadTypes.push(match[1]);
    }
  }

  if (opusPayloadTypes.length === 0) {
    return sdp;
  }

  const requiredParams: Array<[string, string]> = [
    ['stereo', '1'],
    ['sprop-stereo', '1'],
    ['maxaveragebitrate', String(bitrate)],
    ['usedtx', '0'],
    ['useinbandfec', '1'],
  ];

  const requiredKeys = new Set(requiredParams.map(([k]) => k));
  const patchedPayloadTypes = new Set<string>();

  // 1. Update existing a=fmtp:<pt> lines in place
  const updatedLines = lines.map((line) => {
    const fmtpMatch = /^a=fmtp:(\d+)\s+(.*)$/.exec(line);
    if (!fmtpMatch) return line;

    const pt = fmtpMatch[1];
    if (!opusPayloadTypes.includes(pt)) {
      return line;
    }

    patchedPayloadTypes.add(pt);
    const existingTokens = fmtpMatch[2]
      .split(';')
      .map((t) => t.trim())
      .filter((t) => t.length > 0);

    const preserved: string[] = [];
    for (const token of existingTokens) {
      const eqIdx = token.indexOf('=');
      const key = (eqIdx >= 0 ? token.slice(0, eqIdx) : token)
        .trim()
        .toLowerCase();
      if (!requiredKeys.has(key)) {
        preserved.push(token);
      }
    }

    const merged = [
      ...preserved,
      ...requiredParams.map(([k, v]) => `${k}=${v}`),
    ];
    return `a=fmtp:${pt} ${merged.join(';')}`;
  });

  // 2. For any Opus payload type without an existing a=fmtp line, insert one right after its rtpmap
  const missingPayloadTypes = opusPayloadTypes.filter(
    (pt) => !patchedPayloadTypes.has(pt)
  );

  let finalLines = updatedLines;
  if (missingPayloadTypes.length > 0) {
    const missingSet = new Set(missingPayloadTypes);
    const formattedRequired = requiredParams
      .map(([k, v]) => `${k}=${v}`)
      .join(';');

    finalLines = [];
    for (const line of updatedLines) {
      finalLines.push(line);
      const match = rtpmapRegex.exec(line);
      if (match && missingSet.has(match[1])) {
        finalLines.push(`a=fmtp:${match[1]} ${formattedRequired}`);
        missingSet.delete(match[1]);
      }
    }
  }

  return finalLines.join(lineEnding) + (hadTrailingNewline ? lineEnding : '');
}
