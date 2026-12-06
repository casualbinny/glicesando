import { describe, expect, it } from 'vitest';
import { optimizeOpusSdp } from '../opusSdp';

const SAMPLE_SDP_WITH_FMTP = [
  'v=0',
  'o=- 4611731400430051336 2 IN IP4 127.0.0.1',
  's=-',
  't=0 0',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111 103 9 0 8',
  'c=IN IP4 0.0.0.0',
  'a=rtpmap:111 opus/48000/2',
  'a=fmtp:111 minptime=10;useinbandfec=0;usedtx=1;stereo=0',
  'a=rtpmap:103 ISAC/16000',
  'a=fmtp:103 maxbitrate=32000',
  'a=rtpmap:9 G722/8000',
  'a=rtpmap:0 PCMU/8000',
  'a=rtpmap:8 PCMA/8000',
  '',
].join('\r\n');

const SAMPLE_SDP_WITHOUT_FMTP = [
  'v=0',
  'o=- 12345 2 IN IP4 127.0.0.1',
  's=-',
  't=0 0',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111 0',
  'a=rtpmap:111 opus/48000/2',
  'a=rtpmap:0 PCMU/8000',
  '',
].join('\r\n');

describe('optimizeOpusSdp', () => {
  it('merges required stereo music parameters onto an existing Opus a=fmtp line while preserving unrelated params and other codecs', () => {
    const patched = optimizeOpusSdp(SAMPLE_SDP_WITH_FMTP);

    // Preserves CRLF line endings
    expect(patched).toContain('\r\n');

    const lines = patched.split('\r\n');
    const opusFmtp = lines.find((l) => l.startsWith('a=fmtp:111 '));
    expect(opusFmtp).toBeDefined();
    expect(opusFmtp).toContain('minptime=10');
    expect(opusFmtp).toContain('stereo=1');
    expect(opusFmtp).toContain('sprop-stereo=1');
    expect(opusFmtp).toContain('maxaveragebitrate=160000');
    expect(opusFmtp).toContain('usedtx=0');
    expect(opusFmtp).toContain('useinbandfec=1');

    // Old conflicting values were replaced, not duplicated
    expect(opusFmtp).not.toContain('stereo=0');
    expect(opusFmtp).not.toContain('usedtx=1');
    expect(opusFmtp).not.toContain('useinbandfec=0');

    // Other codecs remain untouched
    expect(lines).toContain('a=rtpmap:103 ISAC/16000');
    expect(lines).toContain('a=fmtp:103 maxbitrate=32000');
    expect(lines).toContain('a=rtpmap:0 PCMU/8000');
  });

  it('inserts an a=fmtp line right after a=rtpmap when none exists for Opus', () => {
    const patched = optimizeOpusSdp(SAMPLE_SDP_WITHOUT_FMTP);
    const lines = patched.split('\r\n');

    const rtpmapIdx = lines.indexOf('a=rtpmap:111 opus/48000/2');
    expect(rtpmapIdx).toBeGreaterThan(-1);
    expect(lines[rtpmapIdx + 1]).toBe(
      'a=fmtp:111 stereo=1;sprop-stereo=1;maxaveragebitrate=160000;usedtx=0;useinbandfec=1'
    );
    expect(lines).toContain('a=rtpmap:0 PCMU/8000');
  });

  it('supports configurable bitrate clamped within 128000..256000', () => {
    const high = optimizeOpusSdp(SAMPLE_SDP_WITHOUT_FMTP, 224000);
    expect(high).toContain('maxaveragebitrate=224000');

    const tooLow = optimizeOpusSdp(SAMPLE_SDP_WITHOUT_FMTP, 32000);
    expect(tooLow).toContain('maxaveragebitrate=128000');

    const tooHigh = optimizeOpusSdp(SAMPLE_SDP_WITHOUT_FMTP, 512000);
    expect(tooHigh).toContain('maxaveragebitrate=256000');
  });

  it('returns SDP unchanged when Opus is not present', () => {
    const noOpus = 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 0\r\na=rtpmap:0 PCMU/8000\r\n';
    expect(optimizeOpusSdp(noOpus)).toBe(noOpus);
  });
});
