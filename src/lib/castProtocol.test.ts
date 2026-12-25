import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSenderParameters,
  DISPLAY_MEDIA_CONSTRAINTS,
  generateUniqueCode,
  isValidRoomCode,
  normalizeRoomCode,
  parseClientMessage,
  selectPreferredVideoCodecs,
  TARGET_MAX_FRAMERATE,
  TARGET_VIDEO_BITRATE,
} from './castProtocol';

test('normalizeRoomCode strips non-digits and limits to 6 digits', () => {
  assert.equal(normalizeRoomCode('12-34 5678'), '123456');
  assert.equal(normalizeRoomCode('abc98'), '98');
  assert.equal(normalizeRoomCode(''), '');
});

test('isValidRoomCode only accepts exactly 6 numeric digits', () => {
  assert.equal(isValidRoomCode('482915'), true);
  assert.equal(isValidRoomCode('48291'), false);
  assert.equal(isValidRoomCode('4829150'), false);
  assert.equal(isValidRoomCode('48291a'), false);
});

test('generateUniqueCode avoids existing codes and returns 6 digits', () => {
  const existing = new Set(['123456', '654321']);
  let calls = 0;
  const code = generateUniqueCode(existing, () => {
    calls += 1;
    return calls === 1 ? 123456 : 777888;
  });
  assert.equal(code, '777888');
  assert.equal(isValidRoomCode(code), true);
});

test('selectPreferredVideoCodecs prioritizes H264, VP9, VP8 before RTX/RED', () => {
  const input = [
    { mimeType: 'video/rtx' },
    { mimeType: 'video/AV1' },
    { mimeType: 'video/VP8' },
    { mimeType: 'video/VP9' },
    { mimeType: 'video/H264' },
  ];
  const sorted = selectPreferredVideoCodecs(input);
  assert.deepEqual(
    sorted.map((c) => c.mimeType),
    ['video/H264', 'video/VP9', 'video/VP8', 'video/AV1', 'video/rtx']
  );
});

test('buildSenderParameters configures 1080p60 maintain-framerate encoding', () => {
  const params = buildSenderParameters({
    encodings: [{}],
    transactionId: 'tx-1',
    codecs: [],
    headerExtensions: [],
    rtcp: {},
  });
  assert.equal(params.degradationPreference, 'maintain-framerate');
  assert.equal(params.encodings[0].maxBitrate, TARGET_VIDEO_BITRATE);
  assert.equal(params.encodings[0].maxFramerate, TARGET_MAX_FRAMERATE);
  assert.equal(params.encodings[0].scaleResolutionDownBy, 1);
});

test('DISPLAY_MEDIA_CONSTRAINTS requests 1920x1080 at 60 fps', () => {
  const video = DISPLAY_MEDIA_CONSTRAINTS.video as MediaTrackConstraints;
  assert.deepEqual(video.width, { ideal: 1920, max: 1920 });
  assert.deepEqual(video.height, { ideal: 1080, max: 1080 });
  assert.deepEqual(video.frameRate, { ideal: 60, max: 60 });
});

test('parseClientMessage parses valid messages and rejects malformed input', () => {
  assert.deepEqual(parseClientMessage('{"type":"register-tv"}'), {
    type: 'register-tv',
  });
  assert.deepEqual(
    parseClientMessage('{"type":"join-room","code":"12 34-56"}'),
    { type: 'join-room', code: '123456' }
  );
  assert.deepEqual(
    parseClientMessage(
      JSON.stringify({
        type: 'signal',
        code: '123456',
        payload: { kind: 'offer', sdp: { type: 'offer', sdp: 'v=0' } },
      })
    ),
    {
      type: 'signal',
      code: '123456',
      payload: { kind: 'offer', sdp: { type: 'offer', sdp: 'v=0' } },
    }
  );
  assert.equal(parseClientMessage('not-json'), null);
  assert.equal(parseClientMessage('{"type":"unknown"}'), null);
  assert.equal(parseClientMessage('{"type":"join-room","code":123}'), null);
});
