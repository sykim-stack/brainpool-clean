'use strict';

/**
 * SpeechRecognition 결과 누적 처리.
 *
 * 표준 동작에서는 final 구간이 서로 다른 문장 조각이라 이어 붙여야 한다.
 * 반면 Android Chrome은 말이 진행되는 동안 진화하는 중간 인식본을
 * 각각 새 final로 내보내는 경우가 있다. 그 경우 이전 final은 별도 문장이
 * 아니라 같은 발화의 옛 버전이므로 최신 버전으로 교체해야 한다.
 */

function cleanTranscript(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function comparisonText(value) {
  return cleanTranscript(value)
    .toLowerCase()
    .replace(/[.,!?。！？…]+$/u, '')
    .trim();
}

function tokensOf(value) {
  const text = comparisonText(value).replace(/[.,!?。！？…]/gu, ' ');
  return text ? text.split(/\s+/u).filter(Boolean) : [];
}

function isContiguousSubsequence(needle, haystack) {
  if (!needle.length || needle.length > haystack.length) return false;
  for (let start = 0; start <= haystack.length - needle.length; start += 1) {
    let matched = true;
    for (let offset = 0; offset < needle.length; offset += 1) {
      if (needle[offset] !== haystack[start + offset]) {
        matched = false;
        break;
      }
    }
    if (matched) return true;
  }
  return false;
}

function commonPrefixLength(left, right) {
  let length = 0;
  while (
    length < left.length &&
    length < right.length &&
    left[length] === right[length]
  ) {
    length += 1;
  }
  return length;
}

function longestCommonSubsequenceLength(left, right) {
  const previous = new Array(right.length + 1).fill(0);
  for (let i = 1; i <= left.length; i += 1) {
    let diagonal = 0;
    for (let j = 1; j <= right.length; j += 1) {
      const above = previous[j];
      previous[j] =
        left[i - 1] === right[j - 1]
          ? diagonal + 1
          : Math.max(previous[j], previous[j - 1]);
      diagonal = above;
    }
  }
  return previous[right.length];
}

function hasTerminalPunctuation(value) {
  return /[.!?。！？…]$/u.test(cleanTranscript(value));
}

/**
 * next가 previous와 같은 발화의 새 버전인지 판단한다.
 * 문장부호로 끝난 previous는 완성된 문장으로 보고, next가 그 문장 전체를
 * 포함하는 누적본일 때만 교체한다.
 */
function isRevisionOf(previous, next) {
  const prevText = comparisonText(previous);
  const nextText = comparisonText(next);
  if (!prevText || !nextText) return false;
  if (prevText === nextText) return true;

  const prevTokens = tokensOf(previous);
  const nextTokens = tokensOf(next);
  const shorter = Math.min(prevTokens.length, nextTokens.length);

  const containsPrevious =
    nextText.startsWith(prevText) ||
    isContiguousSubsequence(prevTokens, nextTokens);
  if (containsPrevious) return true;

  // 완성된 문장 뒤에 온 다른 문장은 정상 구간으로 이어 붙인다.
  if (hasTerminalPunctuation(previous)) return false;

  // 짧아진 재전송/옛 버전은 새 문장이 아니다.
  if (
    prevText.startsWith(nextText) ||
    isContiguousSubsequence(nextTokens, prevTokens)
  ) {
    return true;
  }

  const prefix = commonPrefixLength(prevTokens, nextTokens);
  if (prefix >= 2) return true;
  if (prefix >= 1 && shorter <= 3) return true;

  const common = longestCommonSubsequenceLength(prevTokens, nextTokens);
  if (common >= 2 && common / shorter >= 0.6) return true;

  // 누적본이 앞부분을 크게 고쳐 써도 첫 토큰과 핵심 토큰이 남아 있으면
  // 같은 발화의 새 버전으로 본다. 완성 문장(문장부호 종료)은 위에서 제외했다.
  if (prefix >= 1 && common >= 2) return true;

  // "원래 예전에는" -> "예전에는 민을 위해"처럼 짧은 옛 버전의 핵심
  // 토큰이 새 버전에 남아 있는 경우도 같은 발화의 수정으로 본다.
  if (common >= 1 && shorter <= 2 && nextTokens.length > prevTokens.length) {
    return true;
  }

  return false;
}

function mergeFinalSegment(segments, rawNext) {
  const next = cleanTranscript(rawNext);
  if (!next) return segments.slice();
  if (!segments.length) return [next];

  const previous = segments[segments.length - 1];
  if (comparisonText(previous) === comparisonText(next)) {
    return segments.slice();
  }

  if (isRevisionOf(previous, next)) {
    // 더 짧은 옛 버전이 늦게 다시 오면 최신 긴 버전을 유지한다.
    if (
      comparisonText(previous).startsWith(comparisonText(next)) &&
      !comparisonText(next).startsWith(comparisonText(previous))
    ) {
      return segments.slice();
    }
    return [...segments.slice(0, -1), next];
  }

  return [...segments, next];
}

function createVoiceTranscriptState() {
  return { segments: [], interim: '' };
}

/**
 * results: [{ transcript, isFinal }] 형태의 이번 이벤트 결과들.
 * 호출자는 SpeechRecognitionEvent.resultIndex부터 잘라 넘겨야 하며,
 * 그래야 이미 처리한 final을 매 이벤트마다 다시 합치지 않는다.
 */
function applyVoiceResults(state, results) {
  let segments = state && Array.isArray(state.segments) ? state.segments.slice() : [];
  let interim = '';

  for (const result of results || []) {
    const transcript = cleanTranscript(result && result.transcript);
    if (!transcript) continue;
    if (result.isFinal) {
      segments = mergeFinalSegment(segments, transcript);
      interim = '';
    } else {
      // interim은 누적하지 않고 최신 인식본으로 교체한다.
      interim = transcript;
    }
  }

  // final과 같은 interim이 뒤늦게 오면 중복 표시하지 않는다.
  if (
    interim &&
    segments.length &&
    comparisonText(segments[segments.length - 1]) === comparisonText(interim)
  ) {
    interim = '';
  }

  return { segments, interim };
}

function getVoiceTranscript(state, includeInterim) {
  if (!state) return '';
  const parts = Array.isArray(state.segments) ? state.segments.slice() : [];
  const interim = cleanTranscript(state.interim);
  if (includeInterim && interim) {
    const last = parts[parts.length - 1];
    if (!last || !isRevisionOf(last, interim)) {
      parts.push(interim);
    } else if (comparisonText(interim).length > comparisonText(last).length) {
      parts[parts.length - 1] = interim;
    }
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

module.exports = {
  applyVoiceResults,
  cleanTranscript,
  createVoiceTranscriptState,
  getVoiceTranscript,
  isRevisionOf,
  mergeFinalSegment,
};
