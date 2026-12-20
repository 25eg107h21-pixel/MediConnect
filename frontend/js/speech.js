// MediConnect Real Browser Speech-to-Text (Web Speech API) & Text-to-Speech (SpeechSynthesis API)

(function (global) {
  const SpeechRecognitionCtor =
    global.SpeechRecognition || global.webkitSpeechRecognition || null;

  function isSpeechRecognitionSupported() {
    return Boolean(SpeechRecognitionCtor);
  }

  function isSpeechSynthesisSupported() {
    return 'speechSynthesis' in global && 'SpeechSynthesisUtterance' in global;
  }

  function createRecognizer(options = {}) {
    const {
      lang = 'en-US',
      onStatus = () => {},
      onTranscript = () => {},
      onError = () => {},
    } = options;

    if (!SpeechRecognitionCtor) {
      return {
        supported: false,
        start() {
          onError(
            'unsupported',
            'Your browser does not support the Web Speech API (SpeechRecognition). Please use Google Chrome or Microsoft Edge for live microphone captions, or use the typed-text fallback below.'
          );
          onStatus('unsupported', 'Speech recognition not supported in this browser');
        },
        stop() {},
        isRunning: () => false,
      };
    }

    let recognition = null;
    let active = false;
    let shouldKeepAlive = false;

    function buildInstance() {
      const rec = new SpeechRecognitionCtor();
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = lang;

      rec.onstart = () => {
        active = true;
        onStatus('listening', 'Listening — speak clearly into your microphone');
      };

      rec.onresult = (event) => {
        let interim = '';
        let finalChunk = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const result = event.results[i];
          const text = result[0]?.transcript || '';
          if (result.isFinal) {
            finalChunk += `${text} `;
          } else {
            interim += text;
          }
        }
        onTranscript({
          finalChunk: finalChunk.trim(),
          interim: interim.trim(),
        });
      };

      rec.onerror = (event) => {
        const code = event.error || 'unknown';
        let message = 'Speech recognition encountered an error.';
        if (code === 'not-allowed' || code === 'service-not-allowed') {
          shouldKeepAlive = false;
          message = 'Microphone permission was denied. Please allow microphone access in your browser address bar, or use the typed-text fallback.';
          onStatus('denied', 'Microphone permission denied');
        } else if (code === 'no-speech') {
          message = 'No speech detected. Please speak closer to your microphone.';
          onStatus('idle', 'No speech detected — still ready');
        } else if (code === 'audio-capture') {
          shouldKeepAlive = false;
          message = 'No working microphone was detected on this device. Please connect a microphone or use typed text.';
          onStatus('error', 'No microphone detected');
        } else if (code === 'network') {
          shouldKeepAlive = false;
          message = 'Network error during browser speech recognition. Check your connection or use typed text.';
          onStatus('error', 'Network error — try again or type');
        } else if (code === 'aborted') {
          onStatus('stopped', 'Recognition stopped');
          return;
        }
        onError(code, message);
      };

      rec.onend = () => {
        active = false;
        if (shouldKeepAlive) {
          try {
            rec.start();
            return;
          } catch {
            // Fall through to stopped
          }
        }
        onStatus('stopped', 'Microphone stopped');
      };

      return rec;
    }

    return {
      supported: true,
      start(newLang) {
        if (newLang && recognition) {
          recognition.lang = newLang;
        }
        if (active) return;
        shouldKeepAlive = true;
        recognition = buildInstance();
        if (newLang) recognition.lang = newLang;
        try {
          recognition.start();
          onStatus('starting', 'Requesting microphone permission...');
        } catch (err) {
          shouldKeepAlive = false;
          onError('start-error', err?.message || 'Unable to start speech recognition.');
          onStatus('error', 'Could not start microphone');
        }
      },
      stop() {
        shouldKeepAlive = false;
        if (recognition) {
          try {
            recognition.stop();
          } catch {
            // Ignore already stopped state
          }
        }
        active = false;
        onStatus('stopped', 'Microphone stopped');
      },
      isRunning: () => active,
    };
  }

  function getVoices() {
    if (!isSpeechSynthesisSupported()) return [];
    return global.speechSynthesis.getVoices();
  }

  function populateVoiceSelect(selectEl, preferredVoiceName = '') {
    if (!selectEl) return;
    if (!isSpeechSynthesisSupported()) {
      selectEl.innerHTML = '<option value="">Text-to-Speech unavailable in this browser</option>';
      selectEl.disabled = true;
      return;
    }

    const fill = () => {
      const voices = getVoices();
      selectEl.innerHTML = '';
      if (voices.length === 0) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = 'Default system voice';
        selectEl.appendChild(opt);
        return;
      }

      const defaultOpt = document.createElement('option');
      defaultOpt.value = '';
      defaultOpt.textContent = 'Default system voice';
      selectEl.appendChild(defaultOpt);

      // Show English voices first, then others
      const sorted = [...voices].sort((a, b) => {
        const aEn = a.lang.toLowerCase().startsWith('en') ? 0 : 1;
        const bEn = b.lang.toLowerCase().startsWith('en') ? 0 : 1;
        if (aEn !== bEn) return aEn - bEn;
        return a.name.localeCompare(b.name);
      });

      sorted.forEach((voice) => {
        const opt = document.createElement('option');
        opt.value = voice.name;
        opt.textContent = `${voice.name} (${voice.lang})`;
        if (preferredVoiceName && voice.name === preferredVoiceName) {
          opt.selected = true;
        }
        selectEl.appendChild(opt);
      });
    };

    fill();
    if (global.speechSynthesis.onvoiceschanged !== undefined) {
      global.speechSynthesis.addEventListener('voiceschanged', fill);
    }
  }

  function speakText(text, options = {}) {
    const {
      voiceName = '',
      rate = 1.0,
      onStart = () => {},
      onEnd = () => {},
      onError = () => {},
    } = options;

    if (!isSpeechSynthesisSupported()) {
      onError('Your browser does not support SpeechSynthesis Text-to-Speech.');
      return false;
    }
    const clean = String(text || '').trim();
    if (!clean) {
      onError('Please enter a message before clicking Speak.');
      return false;
    }

    global.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(clean);
    const parsedRate = Number(rate);
    utterance.rate = Number.isFinite(parsedRate) ? Math.min(2.0, Math.max(0.5, parsedRate)) : 1.0;

    if (voiceName) {
      const match = getVoices().find((v) => v.name === voiceName);
      if (match) utterance.voice = match;
    }

    utterance.onstart = onStart;
    utterance.onend = onEnd;
    utterance.onerror = (event) => {
      if (event.error === 'canceled' || event.error === 'interrupted') {
        onEnd();
        return;
      }
      onError(`Speech synthesis error: ${event.error || 'unknown error'}`);
    };

    global.speechSynthesis.speak(utterance);
    return true;
  }

  function stopSpeaking() {
    if (isSpeechSynthesisSupported()) {
      global.speechSynthesis.cancel();
    }
  }

  global.MediConnectSpeech = {
    isSpeechRecognitionSupported,
    isSpeechSynthesisSupported,
    createRecognizer,
    getVoices,
    populateVoiceSelect,
    speakText,
    stopSpeaking,
  };
})(window);
