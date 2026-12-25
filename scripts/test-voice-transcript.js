'use strict';

const assert = require('node:assert/strict');
const {
  applyVoiceResults,
  createVoiceTranscriptState,
  getVoiceTranscript,
} = require('../lib/voiceTranscript');

function run(events) {
  let state = createVoiceTranscriptState();
  for (const results of events) {
    state = applyVoiceResults(state, results);
  }
  return state;
}

const final = (transcript) => ({ transcript, isFinal: true });
const interim = (transcript) => ({ transcript, isFinal: false });

// Android Chrome: 진화하는 중간 인식본이 각각 final로 들어와도
// 옛 버전을 누적하지 않고 최신 문장 하나만 남아야 한다.
{
  const state = run([
    [final('예전')],
    [final('예전에는')],
    [final('원래 예전에는')],
    [final('예전에는 민을 위해')],
    [final('예전에는 민을 일본에 보내기로 했던 건')],
    [final('예전에는 민을 일본에 보내기로 했던 건, 그래서')],
    [final('예전에는 만을 일본에 보내려고 했었기 때문에, 만이 일본어를 배우게 하려고 했던 것이었고')],
  ]);
  assert.equal(
    getVoiceTranscript(state, false),
    '예전에는 만을 일본에 보내려고 했었기 때문에, 만이 일본어를 배우게 하려고 했던 것이었고'
  );
}

// 정확히 같은 final 재전송은 한 번만 반영한다.
{
  const state = run([
    [final('오늘 날씨가 좋아요')],
    [final('오늘 날씨가 좋아요')],
    [final('오늘 날씨가 좋아요')],
  ]);
  assert.equal(getVoiceTranscript(state, false), '오늘 날씨가 좋아요');
}

// 서로 다른 정상 문장 구간은 이어 붙인다.
{
  const state = run([
    [final('오늘 날씨가 좋아요.')],
    [final('밥은 먹었어요?')],
    [final('내일 만나요')],
  ]);
  assert.equal(
    getVoiceTranscript(state, false),
    '오늘 날씨가 좋아요. 밥은 먹었어요? 내일 만나요'
  );
}

// interim은 누적하지 않고 최신 결과로 교체한다.
{
  let state = createVoiceTranscriptState();
  state = applyVoiceResults(state, [interim('예전')]);
  assert.equal(getVoiceTranscript(state, true), '예전');
  state = applyVoiceResults(state, [interim('예전에는 민을')]);
  assert.equal(getVoiceTranscript(state, true), '예전에는 민을');
  state = applyVoiceResults(state, [final('예전에는 민을 일본에 보내기로 했던 건')]);
  assert.equal(
    getVoiceTranscript(state, true),
    '예전에는 민을 일본에 보내기로 했던 건'
  );
}

// 확정 문장 뒤의 interim은 다음 구간으로 표시되고, final이 오면 교체된다.
{
  let state = run([[final('첫 문장입니다.')], [interim('두 번째')]]);
  assert.equal(getVoiceTranscript(state, true), '첫 문장입니다. 두 번째');
  state = applyVoiceResults(state, [final('두 번째 문장입니다.')]);
  assert.equal(
    getVoiceTranscript(state, true),
    '첫 문장입니다. 두 번째 문장입니다.'
  );
}

// 세션을 새로 만들면 이전 상태가 남지 않는다.
{
  const first = run([[final('이전 세션')]]);
  const second = createVoiceTranscriptState();
  assert.equal(getVoiceTranscript(first, true), '이전 세션');
  assert.equal(getVoiceTranscript(second, true), '');
}

console.log('voice transcript tests passed');
