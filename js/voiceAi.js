/**
 * 香港廣東話語音泊車助手模組 (js/voiceAi.js)
 *
 * 100% 免費原生 Web Speech API（免 PRO 課金、零月費）：
 * - 語音輸入：使用 `SpeechRecognition / webkitSpeechRecognition` (`zh-HK` 廣東話優先)
 * - 語音朗讀：使用 `window.speechSynthesis` (`zh-HK` 廣東話女聲/男聲優先，開車免睇芒聽建議)
 */

let activeRecognition = null;
let isListening = false;

export function isVoiceRecognitionSupported() {
  if (typeof window === 'undefined') return false;
  return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
}

export function isVoiceSynthesisSupported() {
  if (typeof window === 'undefined') return false;
  return Boolean(window.speechSynthesis && window.SpeechSynthesisUtterance);
}

export function getIsVoiceListening() {
  return isListening;
}

export function stopCantoneseVoiceInput() {
  if (activeRecognition) {
    try {
      activeRecognition.stop();
    } catch {
      // Ignore
    }
    activeRecognition = null;
  }
  isListening = false;
}

export function toggleCantoneseVoiceInput({
  onStart,
  onInterim,
  onFinal,
  onError,
  onEnd
} = {}) {
  if (isListening) {
    stopCantoneseVoiceInput();
    if (typeof onEnd === 'function') onEnd();
    return false;
  }

  const SpeechRec =
    typeof window !== 'undefined'
      ? window.SpeechRecognition || window.webkitSpeechRecognition
      : null;

  if (!SpeechRec) {
    if (typeof onError === 'function') {
      onError('此瀏覽器暫未開放網頁語音識別，你可點輸入框用 iPhone 鍵盤「🎤 廣東話聽寫」直接講話。');
    }
    return false;
  }

  stopVoiceSpeaking();

  const rec = new SpeechRec();
  rec.lang = 'zh-HK';
  rec.continuous = false;
  rec.interimResults = true;
  rec.maxAlternatives = 1;

  let finalTranscript = '';

  rec.onstart = () => {
    isListening = true;
    if (typeof onStart === 'function') onStart();
  };

  rec.onresult = (event) => {
    let interim = '';
    for (let i = event.resultIndex; i < event.results.length; i += 1) {
      const text = event.results[i][0]?.transcript || '';
      if (event.results[i].isFinal) {
        finalTranscript += text;
      } else {
        interim += text;
      }
    }
    if (interim && typeof onInterim === 'function') {
      onInterim(`${finalTranscript}${interim}`.trim());
    }
  };

  rec.onerror = (event) => {
    isListening = false;
    activeRecognition = null;
    if (event?.error === 'aborted') return;
    const msg =
      event?.error === 'not-allowed'
        ? '請允許瀏覽器使用麥克風權限，或使用鍵盤「🎤 聽寫」輸入。'
        : '未能聽清楚，請再按一下麥克風講廣東話（如：附近邊度泊車最平？）。';
    if (typeof onError === 'function') onError(msg);
  };

  rec.onend = () => {
    const clean = finalTranscript.trim();
    isListening = false;
    activeRecognition = null;
    if (clean && typeof onFinal === 'function') {
      onFinal(clean);
    }
    if (typeof onEnd === 'function') onEnd();
  };

  activeRecognition = rec;
  try {
    rec.start();
    return true;
  } catch (err) {
    isListening = false;
    activeRecognition = null;
    if (typeof onError === 'function') {
      onError('無法啟動麥克風，請重試或使用鍵盤語音聽寫。');
    }
    return false;
  }
}

export function stopVoiceSpeaking() {
  if (isVoiceSynthesisSupported()) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // Ignore
    }
  }
}

export function speakCantoneseText(rawText = '', { onEnd } = {}) {
  if (!isVoiceSynthesisSupported() || !rawText) return false;
  stopVoiceSpeaking();

  const clean = String(rawText)
    .replace(/[•●▪▸]/g, '，')
    .replace(/\$(\d+)/g, '$1蚊')
    .replace(/\/hr/gi, '一個鐘')
    .replace(/(\d+(?:\.\d+)?)m\b/g, '$1米')
    .replace(/\s+/g, ' ')
    .trim();

  if (!clean) return false;

  const utter = new window.SpeechSynthesisUtterance(clean);
  const voices = window.speechSynthesis.getVoices() || [];
  const hkVoice =
    voices.find((v) => /zh[-_]?HK|yue/i.test(v.lang)) ||
    voices.find((v) => /zh[-_]?TW|zh/i.test(v.lang));
  if (hkVoice) {
    utter.voice = hkVoice;
    utter.lang = hkVoice.lang;
  } else {
    utter.lang = 'zh-HK';
  }
  utter.rate = 1.05;

  if (typeof onEnd === 'function') {
    utter.onend = onEnd;
    utter.onerror = onEnd;
  }
  window.speechSynthesis.speak(utter);
  return true;
}
