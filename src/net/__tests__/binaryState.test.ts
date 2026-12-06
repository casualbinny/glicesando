import { describe, expect, it } from 'vitest';
import {
  AUDIO_METER_BYTES,
  CLIENT_STATE_BYTES,
  MSG_TYPE_AUDIO_METER,
  MSG_TYPE_CLIENT_STATE,
  MSG_TYPE_WORLD_SNAPSHOT,
  StateFlags,
  WorldSnapshotPlayer,
  decodeAudioMeter,
  decodeClientState,
  decodeComboFlags,
  decodeStatePacket,
  decodeWorldSnapshot,
  encodeAudioMeter,
  encodeClientState,
  encodeComboFlags,
  encodeWorldSnapshot,
  isSeqNewer,
} from '../binaryState';

describe('binaryState (CLIENT_STATE & WORLD_SNAPSHOT)', () => {
  it('round-trips a 24-byte CLIENT_STATE packet accurately', () => {
    const flags = StateFlags.ON_BOOST | StateFlags.CARVING_RIGHT;
    const encoded = encodeClientState({
      flags,
      seq: 42019,
      hostTimeMs: 123456789,
      x: -3.25,
      z: 842.75,
      vx: 4.5,
      speed: 24.125,
    });

    expect(encoded.byteLength).toBe(CLIENT_STATE_BYTES);
    expect(encoded.byteLength).toBe(24);

    const decoded = decodeClientState(encoded);
    expect(decoded.msgType).toBe(MSG_TYPE_CLIENT_STATE);
    expect(decoded.flags).toBe(flags);
    expect(decoded.seq).toBe(42019);
    expect(decoded.hostTimeMs).toBe(123456789);
    expect(decoded.x).toBeCloseTo(-3.25, 5);
    expect(decoded.z).toBeCloseTo(842.75, 5);
    expect(decoded.vx).toBeCloseTo(4.5, 5);
    expect(decoded.speed).toBeCloseTo(24.125, 5);

    const dispatched = decodeStatePacket(encoded);
    expect(dispatched.msgType).toBe(MSG_TYPE_CLIENT_STATE);
  });

  it('round-trips WORLD_SNAPSHOT for 1 to 8 players with exact byte length 8 + 24 * N', () => {
    for (let count = 1; count <= 8; count++) {
      const players: WorldSnapshotPlayer[] = Array.from(
        { length: count },
        (_, slot) => ({
          slot,
          flags: slot % 2 === 0 ? StateFlags.ON_BOOST : StateFlags.CARVING_LEFT | StateFlags.JUMPING,
          combo: slot * 3,
          x: -5 + slot * 1.5,
          z: 100.5 + slot * 12.25,
          vx: (slot - 3.5) * 0.75,
          speed: 18.5 + slot * 0.5,
          score: 1000 * (slot + 1),
        })
      );

      const encoded = encodeWorldSnapshot({
        seq: 100 + count,
        hostTimeMs: 98765432,
        players,
      });

      expect(encoded.byteLength).toBe(8 + 24 * count);
      expect(encoded.byteLength).toBeLessThanOrEqual(200);

      const decoded = decodeWorldSnapshot(encoded);
      expect(decoded.msgType).toBe(MSG_TYPE_WORLD_SNAPSHOT);
      expect(decoded.seq).toBe(100 + count);
      expect(decoded.hostTimeMs).toBe(98765432);
      expect(decoded.players).toHaveLength(count);

      for (let i = 0; i < count; i++) {
        expect(decoded.players[i].slot).toBe(players[i].slot);
        expect(decoded.players[i].flags).toBe(players[i].flags);
        expect(decoded.players[i].combo).toBe(players[i].combo);
        expect(decoded.players[i].x).toBeCloseTo(players[i].x, 5);
        expect(decoded.players[i].z).toBeCloseTo(players[i].z, 5);
        expect(decoded.players[i].vx).toBeCloseTo(players[i].vx, 5);
        expect(decoded.players[i].speed).toBeCloseTo(players[i].speed, 5);
        expect(decoded.players[i].score).toBe(players[i].score);
      }
    }
  });

  it('rejects malformed, truncated, oversized, or invalid-field buffers', () => {
    // Truncated CLIENT_STATE
    expect(() => decodeClientState(new ArrayBuffer(20))).toThrow();
    expect(() => decodeClientState(new ArrayBuffer(28))).toThrow();

    // Wrong msgType
    const wrongType = new ArrayBuffer(24);
    new DataView(wrongType).setUint8(0, 0x99);
    expect(() => decodeClientState(wrongType)).toThrow();
    expect(() => decodeStatePacket(wrongType)).toThrow();

    // NaN float in CLIENT_STATE
    const nanClient = encodeClientState({
      flags: 0,
      seq: 1,
      hostTimeMs: 100,
      x: 0,
      z: 0,
      vx: 0,
      speed: 10,
    });
    new DataView(nanClient).setFloat32(8, Number.NaN, true);
    expect(() => decodeClientState(nanClient)).toThrow();

    // Truncated WORLD_SNAPSHOT (claims 3 players but only has 2 players' bytes)
    const snap = encodeWorldSnapshot({
      seq: 1,
      hostTimeMs: 500,
      players: [
        { slot: 0, flags: 0, combo: 0, x: 0, z: 0, vx: 0, speed: 10, score: 0 },
        { slot: 1, flags: 0, combo: 0, x: 1, z: 2, vx: 0, speed: 10, score: 5 },
      ],
    });
    const truncated = snap.slice(0, snap.byteLength - 4);
    expect(() => decodeWorldSnapshot(truncated)).toThrow();

    // Invalid playerCount (0 or 9)
    const zeroPlayers = new ArrayBuffer(8);
    new DataView(zeroPlayers).setUint8(0, MSG_TYPE_WORLD_SNAPSHOT);
    new DataView(zeroPlayers).setUint8(1, 0);
    expect(() => decodeWorldSnapshot(zeroPlayers)).toThrow();

    expect(() =>
      encodeWorldSnapshot({ seq: 1, hostTimeMs: 1, players: [] })
    ).toThrow();

    // Invalid slot (> 7)
    const badSlotBuf = new ArrayBuffer(8 + 24);
    const badView = new DataView(badSlotBuf);
    badView.setUint8(0, MSG_TYPE_WORLD_SNAPSHOT);
    badView.setUint8(1, 1);
    badView.setUint8(8, 9); // slot 9 invalid
    expect(() => decodeWorldSnapshot(badSlotBuf)).toThrow();
  });

  it('round-trips a 10-byte AUDIO_METER packet accurately', () => {
    const bands = [0.9, 0.75, 0.5, 0.4, 0.3, 0.2, 0.1];
    const encoded = encodeAudioMeter({ level: 0.8, bands, flags: 3 });
    expect(encoded.byteLength).toBe(AUDIO_METER_BYTES);

    const decoded = decodeAudioMeter(encoded);
    expect(decoded.msgType).toBe(MSG_TYPE_AUDIO_METER);
    expect(decoded.level).toBeCloseTo(0.8, 2);
    expect(decoded.flags).toBe(3);
    for (let i = 0; i < 7; i++) {
      expect(decoded.bands[i]).toBeCloseTo(bands[i], 2);
    }

    expect(decodeStatePacket(encoded).msgType).toBe(MSG_TYPE_AUDIO_METER);
  });

  it('compares wrapping Uint16 sequence numbers accurately', () => {
    expect(isSeqNewer(2, 1)).toBe(true);
    expect(isSeqNewer(1, 2)).toBe(false);
    expect(isSeqNewer(5, 5)).toBe(false);
    // Wraparound across 65535 -> 0
    expect(isSeqNewer(0, 65535)).toBe(true);
    expect(isSeqNewer(5, 65530)).toBe(true);
    expect(isSeqNewer(65530, 5)).toBe(false);
  });

  it('packs and unpacks activeCombo and safeBandIndex into upper 4 bits of StateFlags without disturbing lower bits', () => {
    const baseFlags =
      StateFlags.ON_BOOST | StateFlags.CARVING_LEFT | StateFlags.JUMPING;

    // None
    const noneFlags = baseFlags | encodeComboFlags('none', -1);
    expect(noneFlags & 0x0f).toBe(baseFlags);
    expect(decodeComboFlags(noneFlags)).toEqual({
      activeCombo: 'none',
      safeBandIndex: -1,
    });

    // All 7 same_color bands & all 7 ultimate bands
    for (let band = 0; band < 7; band++) {
      const scFlags = baseFlags | encodeComboFlags('same_color', band);
      expect(scFlags & 0x0f).toBe(baseFlags);
      expect(decodeComboFlags(scFlags)).toEqual({
        activeCombo: 'same_color',
        safeBandIndex: band,
      });

      const ultFlags = baseFlags | encodeComboFlags('ultimate', band);
      expect(ultFlags & 0x0f).toBe(baseFlags);
      expect(decodeComboFlags(ultFlags)).toEqual({
        activeCombo: 'ultimate',
        safeBandIndex: band,
      });
    }

    // Round-trip inside 24-byte CLIENT_STATE packet
    const pktFlags =
      StateFlags.ON_BOOST | encodeComboFlags('ultimate', 4);
    const decoded = decodeClientState(
      encodeClientState({
        flags: pktFlags,
        seq: 7,
        hostTimeMs: 1000,
        x: 2.5,
        z: 300,
        vx: -1.5,
        speed: 38,
      })
    );
    expect(decoded.flags & 0x0f).toBe(StateFlags.ON_BOOST);
    expect(decodeComboFlags(decoded.flags)).toEqual({
      activeCombo: 'ultimate',
      safeBandIndex: 4,
    });
  });
});
