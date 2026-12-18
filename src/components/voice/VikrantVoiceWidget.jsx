import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Loader2,
  Mic,
  MicOff,
  Square,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { getAccessToken } from '../../api/client';
import {
  VIKRANT_STATES,
  converseWithVikrant,
  encodePcm16WavBase64,
  endVikrantSession,
  mapVoiceErrorMessage,
  synthesizeVikrantSpeech,
  transcribeVoiceAudio,
} from '../../api/vikrantVoice';

export default function VikrantVoiceWidget({ darkMode = false, currentUser = null }) {
  const [open, setOpen] = useState(false);
  const [voiceState, setVoiceState] = useState(VIKRANT_STATES.IDLE);
  const [muted, setMuted] = useState(false);
  const [sessionId, setSessionId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [errorMessage, setErrorMessage] = useState('');

  const streamRef = useRef(null);
  const audioCtxRef = useRef(null);
  const processorRef = useRef(null);
  const sourceRef = useRef(null);
  const chunksRef = useRef([]);
  const sampleRateRef = useRef(16000);
  const playbackRef = useRef(null);
  const playbackUrlRef = useRef(null);
  const abortRef = useRef(null);

  const cleanupRecordingHardware = () => {
    try {
      processorRef.current?.disconnect();
      sourceRef.current?.disconnect();
    } catch {
      // ignore disconnect errors
    }
    processorRef.current = null;
    sourceRef.current = null;
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
  };

  const stopPlayback = () => {
    if (playbackRef.current) {
      playbackRef.current.pause();
      playbackRef.current = null;
    }
    if (playbackUrlRef.current) {
      URL.revokeObjectURL(playbackUrlRef.current);
      playbackUrlRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      cleanupRecordingHardware();
      stopPlayback();
    };
  }, []);

  const startRecording = async () => {
    if (voiceState === VIKRANT_STATES.RECORDING || voiceState === VIKRANT_STATES.PROCESSING) {
      return;
    }
    stopPlayback();
    setErrorMessage('');

    if (!navigator?.mediaDevices?.getUserMedia) {
      setVoiceState(VIKRANT_STATES.ERROR);
      setErrorMessage('Browser microphone capture is not supported in this context.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;

      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      const audioCtx = new AudioCtx();
      audioCtxRef.current = audioCtx;
      sampleRateRef.current = audioCtx.sampleRate || 16000;

      const source = audioCtx.createMediaStreamSource(stream);
      sourceRef.current = source;

      const processor = audioCtx.createScriptProcessor(4096, 1, 1);
      processorRef.current = processor;
      chunksRef.current = [];

      processor.onaudioprocess = (event) => {
        const channel = event.inputBuffer.getChannelData(0);
        chunksRef.current.push(new Float32Array(channel));
      };

      source.connect(processor);
      processor.connect(audioCtx.destination);
      setVoiceState(VIKRANT_STATES.RECORDING);
    } catch (err) {
      cleanupRecordingHardware();
      setVoiceState(VIKRANT_STATES.ERROR);
      setErrorMessage(mapVoiceErrorMessage(err));
    }
  };

  const stopRecordingAndProcess = async () => {
    if (voiceState !== VIKRANT_STATES.RECORDING) return;

    const captured = chunksRef.current;
    const sampleRate = sampleRateRef.current;
    cleanupRecordingHardware();

    const totalLen = captured.reduce((acc, buf) => acc + buf.length, 0);
    if (totalLen === 0) {
      setVoiceState(VIKRANT_STATES.ERROR);
      setErrorMessage('No audio was captured. Please hold or press Speak and try again.');
      return;
    }

    const merged = new Float32Array(totalLen);
    let offset = 0;
    for (const buf of captured) {
      merged.set(buf, offset);
      offset += buf.length;
    }

    setVoiceState(VIKRANT_STATES.PROCESSING);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const wavBase64 = encodePcm16WavBase64(merged, sampleRate);
      const stt = await transcribeVoiceAudio(wavBase64, { signal: controller.signal });
      const transcript = String(stt?.text || '').trim();

      if (!transcript) {
        setVoiceState(VIKRANT_STATES.ERROR);
        setErrorMessage('No clear speech was detected. Please try speaking again.');
        return;
      }

      setMessages((prev) => [
        ...prev,
        { id: `u-${Date.now()}`, role: 'user', text: transcript },
      ]);

      const conv = await converseWithVikrant(
        {
          text: transcript,
          sessionId,
          patientId: currentUser?.patientId || null,
          tenantId: currentUser?.tenantId || null,
        },
        { signal: controller.signal }
      );

      if (conv?.session_id) {
        setSessionId(conv.session_id);
      }

      const replyText = String(conv?.response || '').trim() || 'I could not generate a response.';
      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: 'assistant',
          text: replyText,
          intent: conv?.intent || 'unknown',
        },
      ]);

      if (!muted && replyText) {
        try {
          const wavBlob = await synthesizeVikrantSpeech(
            { text: replyText },
            { signal: controller.signal }
          );
          const url = URL.createObjectURL(wavBlob);
          playbackUrlRef.current = url;
          const audio = new Audio(url);
          playbackRef.current = audio;
          setVoiceState(VIKRANT_STATES.SPEAKING);
          audio.onended = () => {
            stopPlayback();
            setVoiceState(VIKRANT_STATES.IDLE);
          };
          audio.onerror = () => {
            stopPlayback();
            setVoiceState(VIKRANT_STATES.IDLE);
          };
          await audio.play();
          return;
        } catch {
          // Speech playback failure should not hide the text response
        }
      }

      setVoiceState(VIKRANT_STATES.IDLE);
    } catch (err) {
      if (err?.name === 'AbortError') {
        setVoiceState(VIKRANT_STATES.IDLE);
        return;
      }
      setVoiceState(VIKRANT_STATES.ERROR);
      setErrorMessage(mapVoiceErrorMessage(err));
    }
  };

  const handleClear = async () => {
    abortRef.current?.abort();
    cleanupRecordingHardware();
    stopPlayback();
    const activeSession = sessionId;
    setSessionId(null);
    setMessages([]);
    setErrorMessage('');
    setVoiceState(VIKRANT_STATES.IDLE);
    if (activeSession) {
      endVikrantSession(activeSession).catch(() => {});
    }
  };

  const cardBg = darkMode
    ? 'bg-slate-900 border-slate-700 text-slate-100'
    : 'bg-white border-slate-200 text-slate-900';

  return (
    <div className="fixed bottom-5 right-5 z-50 flex flex-col items-end gap-3">
      {open && (
        <section
          aria-label="VIKRANT Voice Assistant"
          className={`w-[22rem] sm:w-96 rounded-2xl border shadow-2xl overflow-hidden ${cardBg}`}
        >
          <header className="flex items-center justify-between px-4 py-3 bg-slate-900 text-white border-b border-slate-800">
            <div className="flex items-center gap-2.5">
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-teal-600 text-white">
                <Mic className="w-4 h-4" />
              </span>
              <div>
                <h2 className="text-sm font-semibold leading-tight">VIKRANT Voice</h2>
                <p className="text-[11px] text-teal-300">Local Push-to-Talk Assistant</p>
              </div>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setMuted((m) => !m)}
                aria-label={muted ? 'Unmute spoken responses' : 'Mute spoken responses'}
                className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800"
              >
                {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
              </button>
              <button
                type="button"
                onClick={handleClear}
                aria-label="Clear voice conversation"
                className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800"
              >
                <Trash2 className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close VIKRANT voice panel"
                className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </header>

          <div className="h-64 overflow-y-auto p-3 space-y-2.5 text-sm">
            {messages.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400 text-center py-8 px-4">
                Press <strong>Start Speaking</strong> to ask about doctors, appointments, or hospital services.
              </p>
            ) : (
              messages.map((msg) => (
                <div
                  key={msg.id}
                  className={`flex flex-col ${
                    msg.role === 'user' ? 'items-end' : 'items-start'
                  }`}
                >
                  <div
                    className={`max-w-[85%] rounded-xl px-3 py-2 text-xs leading-relaxed ${
                      msg.role === 'user'
                        ? 'bg-teal-600 text-white'
                        : darkMode
                          ? 'bg-slate-800 text-slate-100'
                          : 'bg-slate-100 text-slate-800'
                    }`}
                  >
                    {msg.text}
                  </div>
                </div>
              ))
            )}
          </div>

          {!getAccessToken() && (
            <div
              role="status"
              className="mx-3 mb-2 rounded-lg bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-300"
            >
              Authentication required: Sign in with Keycloak OIDC to send voice requests.
            </div>
          )}

          {errorMessage && (
            <div
              role="alert"
              className="mx-3 mb-2 flex items-start gap-2 rounded-lg bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800 px-3 py-2 text-xs text-red-700 dark:text-red-300"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMessage}</span>
            </div>
          )}

          <footer className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
            <span className="text-xs font-medium text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
              {voiceState === VIKRANT_STATES.RECORDING && (
                <>
                  <span className="h-2.5 w-2.5 rounded-full bg-red-500 animate-pulse" />
                  Listening...
                </>
              )}
              {voiceState === VIKRANT_STATES.PROCESSING && (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-teal-600" />
                  Processing...
                </>
              )}
              {voiceState === VIKRANT_STATES.SPEAKING && (
                <>
                  <Volume2 className="w-3.5 h-3.5 text-teal-600" />
                  Speaking...
                </>
              )}
              {(voiceState === VIKRANT_STATES.IDLE || voiceState === VIKRANT_STATES.ERROR) && (
                'Ready (Push-to-Talk)'
              )}
            </span>

            {voiceState === VIKRANT_STATES.RECORDING ? (
              <button
                type="button"
                onClick={stopRecordingAndProcess}
                className="inline-flex items-center gap-1.5 rounded-xl bg-red-600 hover:bg-red-700 text-white px-3.5 py-2 text-xs font-semibold shadow-sm"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
                Stop & Send
              </button>
            ) : (
              <button
                type="button"
                disabled={voiceState === VIKRANT_STATES.PROCESSING}
                onClick={startRecording}
                className="inline-flex items-center gap-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white px-3.5 py-2 text-xs font-semibold shadow-sm"
              >
                <Mic className="w-3.5 h-3.5" />
                Start Speaking
              </button>
            )}
          </footer>
        </section>
      )}

      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-label={open ? 'Minimize VIKRANT voice assistant' : 'Open VIKRANT voice assistant'}
        className="inline-flex items-center gap-2 rounded-full bg-slate-900 hover:bg-slate-800 text-white border border-teal-500/40 px-4 py-3 shadow-xl transition"
      >
        <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-teal-600">
          {voiceState === VIKRANT_STATES.RECORDING ? (
            <MicOff className="w-3.5 h-3.5" />
          ) : (
            <Mic className="w-3.5 h-3.5" />
          )}
        </span>
        <span className="text-xs font-semibold tracking-wide">VIKRANT</span>
      </button>
    </div>
  );
}
