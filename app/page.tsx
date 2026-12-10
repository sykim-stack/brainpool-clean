'use client';

import { useState, useCallback, useEffect, useRef } from 'react';
import BrainHeader from '@/components/BrainHeader';
import ChatBubble from '@/components/ChatBubble';
import ChatInput from '@/components/ChatInput';
import OpportunityBanner, { type OpportunityItem } from '@/components/OpportunityBanner';
import RoomList from '@/components/RoomList';
import RoomBar from '@/components/RoomBar';
import WordModal from '@/components/WordModal';
import WordPreviewSheet from '@/components/WordPreviewSheet';
import CorePhrase from '@/components/CorePhrase';
import KiipPractice from '@/components/KiipPractice';
import ShareRoomModal from '@/components/ShareRoomModal';
import { speakNow } from '@/lib/tts';
import styles from './page.module.css';

interface Message {
  messageId: string;
  original: string;
  translated: string;
  translations?: { ko?: string; vi?: string; en?: string };
  sourceLang?: string;
  targetLang?: string;
  emotion?: string;
  riskScore?: number;
  intent?: string;
  culturalNote?: string;
  timestamp: string;
  userId?: string;
  audioUrl?: string;
}

interface Room {
  roomId: string;
  title: string;
  inviteCode?: string;
  messageCount?: number;
  isPublic?: boolean;
  ownerDeviceId?: string;
}

interface DailyWord {
  word: string;
  meaning?: string;
  usage?: string;
  culturalNote?: string;
}

const subscribePush = async (deviceId: string) => {
  try {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
    const reg = await navigator.serviceWorker.ready;
    const existing = await reg.pushManager.getSubscription();
    if (existing) return;
    const sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY,
    });
    await fetch('/api/push/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: deviceId, subscription: sub }),
    });
  } catch (e) {
    console.warn('[Push] 구독 실패:', e);
  }
};

const DEVICE_ID_KEY = 'corering_device_id';
const OWNER_KEY = 'corenull_owner_key';

function readOwnerKey(): string {
  if (typeof window === 'undefined') return '';
  return localStorage.getItem(OWNER_KEY)?.trim() || '';
}

function authHeaders(deviceId: string, extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {
    'x-device-id': deviceId,
    ...extra,
  };
  const ownerKey = readOwnerKey();
  if (ownerKey) headers['x-owner-key'] = ownerKey;
  return headers;
}

const OPPORTUNITY_LABEL: Record<string, string> = {
  'suggest.corering': '💬 번역 도움이 필요하신가요?',
  'trigger.hajunai.celebrate': '🍎 씨앗이 열매가 됐어요',
  'trigger.hajunai.nudge': '🌱 씨앗이 기다리고 있어요',
};

const COREHUB_OPP_URL = 'https://brainpool-corehub.vercel.app/api/corehub/opportunities';

function mapOpportunities(raw: any[]): OpportunityItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 3).map((item: any) => ({
    id: String(item.id),
    label:
      OPPORTUNITY_LABEL[item.action_type] ||
      item.payload?.message ||
      '발견',
  }));
}

const LEGACY_DEVICE_ID_KEY = 'deviceId';

function readOrCreateDeviceId(): string {
  const existing = localStorage.getItem(DEVICE_ID_KEY);
  if (existing) return existing;
  const legacy = localStorage.getItem(LEGACY_DEVICE_ID_KEY);
  if (legacy) {
    localStorage.setItem(DEVICE_ID_KEY, legacy);
    return legacy;
  }
  const fresh = crypto.randomUUID();
  localStorage.setItem(DEVICE_ID_KEY, fresh);
  return fresh;
}

const fetchDailyWord = async (): Promise<DailyWord & { _error?: string }> => {
  const res = await fetch('/api/phrase', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ action: 'get-random-word' }),
  }).catch(() => null);
  if (!res || !res.ok) return { word: '', _error: 'fetch_failed' };
  const text = await res.text().catch(() => null);
  if (!text) return { word: '', _error: 'empty' };
  const json = JSON.parse(text) as {
    success?: boolean;
    payload?: { word?: string; meaning?: string; usage?: string; culturalNote?: string };
  };
  if (!json.success || !json.payload?.word) return { word: '', _error: 'no_payload' };
  return {
    word: json.payload.word,
    meaning: json.payload.meaning,
    usage: json.payload.usage,
    culturalNote: json.payload.culturalNote,
  };
};

export default function Home({ initialRoomId, initialMessages = [] }: { initialRoomId?: string; initialMessages?: any[] } = {}) {
  const [messages, setMessages] = useState<Message[]>(initialMessages);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [currentRoomId, setCurrentRoomId] = useState<string | null>(null);
  const [currentRoomCode, setCurrentRoomCode] = useState('------');
  const [isRoomMode, setIsRoomMode] = useState(false);
  const [isTyping, setIsTyping] = useState(false);
  const [selectedMessage, setSelectedMessage] = useState<Message | null>(null);
  const [selectedWord, setSelectedWord] = useState<any>(null);
  const [wordPreviewOpen, setWordPreviewOpen] = useState(false);
  const [wordPreviewLoading, setWordPreviewLoading] = useState(false);
  const [wordPreviewAnchor, setWordPreviewAnchor] = useState({ x: 0, y: 0 });
  const [isLoading, setIsLoading] = useState(false);
  const [deviceId, setDeviceId] = useState('');
  const chatRef = useRef<HTMLDivElement>(null);
  const [firstLanguage, setFirstLanguage] = useState<string | null>(null);
  const [dailyWord, setDailyWord] = useState<DailyWord>({
    word: 'xin chào',
    meaning: '안녕하세요',
    usage: '처음 만나는 사람에게 쓰는 인사',
    culturalNote: '남부에서는 "chào" 만으로도 자연스러워요',
  });
  const [showDaily, setShowDaily] = useState(true);
  const [showRoomBanner, setShowRoomBanner] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [updateAvailable, setUpdateAvailable] = useState(false);

  // ── 빌드 버전 불일치 감지 ──
  // 구번들(오래 열린 탭)이 새 API 계약을 조용히 실패하는 사고(채팅 전송 불가) 방지.
  // 강제 리로드하지 않는다 — 사용자 작업(작성 중 입력) 보호.
  useEffect(() => {
    const KEY = 'corering_build_id';
    const check = async () => {
      try {
        const res = await fetch('/api/version', { cache: 'no-store' });
        if (!res.ok) return;
        const j = await res.json().catch(() => null);
        const buildId: string | undefined = j?.buildId;
        if (!buildId) return;
        const known = window.localStorage.getItem(KEY);
        if (!known) {
          window.localStorage.setItem(KEY, buildId);
          return;
        }
        if (known !== buildId) setUpdateAvailable(true);
      } catch {
        /* 오프라인/순간 네트워크 오류는 조용히 — 전송 오류 배너와 무관 */
      }
    };
    check();
    const t = window.setInterval(check, 5 * 60 * 1000);
    return () => window.clearInterval(t);
  }, []);

  const applyUpdate = () => {
    fetch('/api/version', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (j?.buildId) window.localStorage.setItem('corering_build_id', j.buildId);
      })
      .catch(() => {})
      .finally(() => window.location.reload());
  };
  const [shareRoomCode, setShareRoomCode] = useState<string | null>(null);
  const [shareRoomId, setShareRoomId] = useState<string | null>(null);
  const [langHistory, setLangHistory] = useState<string[]>([]);
  const [activeTab, setActiveTab] = useState<'ring' | 'phrase' | 'kiip'>('ring');
  const [myRooms, setMyRooms] = useState<Room[]>(() => {
    if (typeof window === 'undefined') return [];
    return JSON.parse(localStorage.getItem('myRooms') || '[]');
  });
  const [deferredPrompt, setDeferredPrompt] = useState<any>(null);
  const [showIOSGuide, setShowIOSGuide] = useState(false);
  const [opportunities, setOpportunities] = useState<OpportunityItem[]>([]);
  const dismissedOppRef = useRef<Set<string>>(new Set());

  const saveMyRoom = (room: Room) => {
    setMyRooms((prev) => {
      if (prev.find((r) => r.roomId === room.roomId)) return prev;
      const updated = [room, ...prev].slice(0, 10);
      localStorage.setItem('myRooms', JSON.stringify(updated));
      return updated;
    });
  };

  useEffect(() => {
    window.addEventListener('beforeinstallprompt', (e: any) => {
      e.preventDefault();
      setDeferredPrompt(e);
    });
  }, []);

  const handleInstall = useCallback(async () => {
    const isIOS = /iphone|ipad|ipod/.test(navigator.userAgent.toLowerCase());
    if (deferredPrompt) {
      deferredPrompt.prompt();
      await deferredPrompt.userChoice;
      setDeferredPrompt(null);
    } else if (isIOS) setShowIOSGuide(true);
  }, [deferredPrompt]);

  useEffect(() => {
    const el = chatRef.current;
    if (!el) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 150) el.scrollTop = el.scrollHeight;
  }, [messages]);

  useEffect(() => {
    setDeviceId(readOrCreateDeviceId());
  }, []);

  useEffect(() => {
    try {
      const saved = localStorage.getItem('recentTranslations');
      if (saved) setMessages(JSON.parse(saved));
    } catch {}
  }, []);

  useEffect(() => {
    if (currentRoomId) return;
    try {
      localStorage.setItem('recentTranslations', JSON.stringify(messages.slice(-30)));
    } catch {}
  }, [messages, currentRoomId]);

  useEffect(() => {
    fetchDailyWord().then((r) => {
      if (!r._error && r.word) setDailyWord(r);
    });
  }, []);

  useEffect(() => {
    if (messages.length > 0) setShowDaily(false);
  }, [messages.length]);

  const loadRooms = useCallback(async () => {
    const res = await fetch('/api/chat/rooms', { headers: authHeaders(deviceId) }).catch(() => null);
    if (!res) return;
    const data = await res.json().catch(() => null);
    if (data?.payload?.rooms) setRooms(data.payload.rooms);
  }, [deviceId]);

  useEffect(() => {
    loadRooms();
  }, [loadRooms]);

  useEffect(() => {
    if (!deviceId) return;
    if (typeof Notification !== 'undefined' && Notification.requestPermission) {
      Notification.requestPermission()
        .then((p) => {
          if (p === 'granted') subscribePush(deviceId);
        })
        .catch(() => {});
    }
  }, [deviceId]);

  const refreshOpportunities = useCallback(async (ownerKey: string) => {
    if (!ownerKey) return;
    try {
      const res = await fetch(
        `${COREHUB_OPP_URL}?owner_key=${encodeURIComponent(ownerKey)}&status=open&limit=5`,
        { cache: 'no-store' }
      ).catch(() => null);
      if (!res || !res.ok) return;
      const data = await res.json().catch(() => null);
      const raw = Array.isArray(data?.data)
        ? data.data
        : data?.payload?.opportunities || data?.opportunities || [];
      const mapped = mapOpportunities(raw).filter((o) => !dismissedOppRef.current.has(o.id));
      setOpportunities(mapped);
    } catch (e) {
      console.warn('[opp] refresh failed', e);
    }
  }, []);

  useEffect(() => {
    if (!deviceId) return;
    refreshOpportunities(readOwnerKey() || deviceId);
  }, [deviceId, refreshOpportunities]);

  const handleExitRoom = useCallback(() => {
    setCurrentRoomId(null);
    setCurrentRoomCode('------');
    setMessages([]);
    setIsRoomMode(false);
  }, []);

  useEffect(() => {
    if (!currentRoomId) return;
    let isPolling = false;
    let cancelled = false;
    const poll = async () => {
      if (isPolling || cancelled) return;
      isPolling = true;
      try {
        const res = await fetch('/api/chat', {
          method: 'POST',
          headers: authHeaders(deviceId, {
            'Content-Type': 'application/json; charset=utf-8',
          }),
          body: JSON.stringify({ action: 'poll', roomId: currentRoomId, limit: 50 }),
        });
        if (cancelled || !res?.ok) return;
        const data = await res.json().catch(() => null);
        if (cancelled || !data) return;
        if (data._error === 'ROOM_DELETED') {
          alert('이 방은 삭제되었습니다.');
          handleExitRoom();
          return;
        }
        const rawMsgs = data.payload?.messages || [];
        if (!rawMsgs.length) return;
        const enriched = [...rawMsgs].reverse().map((m: any) => {
          const srcLang = m.sourceLang || (/[가-힣]/.test(m.original || '') ? 'ko' : 'vi');
          const tgtLang = m.targetLang || (srcLang === 'ko' ? 'vi' : 'ko');
          return {
            messageId: m.messageId || m.id,
            original: m.original || '',
            translated:
              m.translated ||
              m.translations?.[tgtLang] ||
              m.translations?.[srcLang] ||
              m.original,
            sourceLang: srcLang,
            targetLang: tgtLang,
            emotion: typeof m.emotion === 'string' ? m.emotion : m.emotion?.primary || 'neutral',
            riskScore: m.riskScore ?? 0,
            intent: m.intent,
            culturalNote: m.culturalNote,
            timestamp: m.timestamp || m.createdAt,
            userId: m.userId || '',
            audioUrl: m.audioUrl,
          };
        });
        if (!cancelled) setMessages(enriched);
      } catch (e: any) {
        if (!cancelled) console.warn('[poll]', e.message);
      } finally {
        isPolling = false;
      }
    };
    poll();
    const interval = setInterval(poll, 2000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [currentRoomId, deviceId, handleExitRoom]);

  useEffect(() => {
    if (messages.length > 0 && messages[0].sourceLang && !firstLanguage) {
      setFirstLanguage(messages[0].sourceLang);
    }
  }, [messages.length, firstLanguage]);

  const sendMessageToRoom = async (roomId: string, text: string) => {
      setSendError(null);
      let res: Response | null = null;
      try {
        res = await fetch('/api/chat', {
          method: 'POST',
          headers: authHeaders(deviceId, {
            'Content-Type': 'application/json; charset=utf-8',
          }),
          body: JSON.stringify({
            action: 'send',
            roomId,
            userId: deviceId,
            original: text,
            analyze: true,
          }),
        });
      } catch {
        setSendError('네트워크 오류로 메시지를 보내지 못했어요. 연결을 확인하고 다시 시도해 주세요.');
        return;
      }
      const data = res.ok ? await res.json().catch(() => null) : null;
      if (!res.ok || data?._error) {
        // _error는 문자열일 수도, {code,message} 객체일 수도 있다 (서버 계약)
        const errRaw: any = data?._error;
        const code =
          typeof errRaw === 'string' ? errRaw : (errRaw?.code ?? `HTTP ${res.status}`);
        if (code === 'ROOM_DELETED') {
          alert('이 방은 삭제되었습니다.');
          handleExitRoom();
          return;
        }
        if (res.status === 401 || res.status === 403) {
          setSendError(`인증에 문제가 생겼어요 (${code}). 페이지를 새로고침한 뒤 다시 시도해 주세요.`);
        } else if (res.status === 404) {
          setSendError(`방을 찾을 수 없어요 (${code}). 홈으로 이동한 뒤 다시 시도해 주세요.`);
        } else if (res.status >= 500) {
          setSendError(`서버가 잠시 아파요 (${code}). 잠시 후 다시 시도해 주세요.`);
        } else {
          setSendError(`메시지 전송에 실패했어요 (${code}).`);
        }
        return;
      }
    };

  const handleSend = useCallback(
    async (text: string) => {
      setIsLoading(true);
      setSendError(null);
      if (!currentRoomId) {
        try {
          let res: Response | null = null;
          try {
            res = await fetch('/api/brainpool', {
              method: 'POST',
              headers: authHeaders(deviceId, {
                'Content-Type': 'application/json; charset=utf-8',
              }),
              body: JSON.stringify({ text, device_id: deviceId }),
            });
          } catch {
            setSendError('네트워크 오류로 번역을 요청하지 못했어요. 연결을 확인하고 다시 시도해 주세요.');
            setIsLoading(false);
            return;
          }
          const data = res.ok ? await res.json().catch(() => null) : null;
          if (!res.ok || !data?.payload) {
            setSendError(`번역 요청이 실패했어요 (HTTP ${res.status}). 잠시 후 다시 시도해 주세요.`);
            setIsLoading(false);
            return;
          }
          if (data?.payload) {
            const p = data.payload;
            const srcLang = p.sourceLang || null;
            const tgtLang = p.targetLang || (srcLang === 'ko' ? 'vi' : 'ko');
            setMessages((prev) => [
              ...prev,
              {
                messageId: p.id || crypto.randomUUID(),
                original: p.original || text,
                translated: p.translated || text,
                sourceLang: srcLang,
                targetLang: tgtLang,
                emotion: p.emotion || 'neutral',
                riskScore: p.riskScore ?? 0,
                intent: p.intent,
                culturalNote: p.culturalNote,
                timestamp: new Date().toISOString(),
                userId: deviceId,
              },
            ]);
            setLangHistory((prev) => {
              const updated = [...prev, srcLang || 'unknown'];
              if (updated.includes('ko') && updated.includes('vi')) setShowRoomBanner(true);
              return updated;
            });
            window.setTimeout(() => refreshOpportunities(readOwnerKey() || deviceId), 1800);
          }
        } catch (e: any) {
          setSendError('번역 요청 중 오류가 발생했어요. 잠시 후 다시 시도해 주세요.');
          console.warn('[brainpool send]', e?.message || e);
        }
        setIsLoading(false);
        return;
      }
      await sendMessageToRoom(currentRoomId, text);
      window.setTimeout(() => refreshOpportunities(readOwnerKey() || deviceId), 1800);
      setIsLoading(false);
    },
    [currentRoomId, deviceId, refreshOpportunities],
  );

  const handleJoinByCode = useCallback(async (inviteCode: string) => {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ action: 'join', inviteCode }),
    }).catch(() => null);
    const data = res ? await res.json().catch(() => null) : null;
    if (data?.payload?.room) {
      setCurrentRoomId(data.payload.room.roomId);
      setCurrentRoomCode(data.payload.room.inviteCode || '------');
      saveMyRoom(data.payload.room);
      setIsRoomMode(false);
    } else alert('방을 찾을 수 없습니다. 코드를 확인해주세요.');
  }, []);

  useEffect(() => {
    if (initialRoomId) {
      (async () => {
        const res = await fetch('/api/chat/rooms/' + initialRoomId).catch(() => null);
        const data = res ? await res.json().catch(() => null) : null;
        if (data?.payload?.room) {
          setMessages([]);
          setCurrentRoomId(data.payload.room.roomId);
          setCurrentRoomCode(data.payload.room.inviteCode || '------');
          saveMyRoom(data.payload.room);
        }
      })();
      return;
    }
    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    const roomParam = params.get('room');
    if (code) {
      handleJoinByCode(code.toUpperCase());
      window.history.replaceState({}, '', window.location.pathname);
    } else if (roomParam) {
      (async () => {
        const res = await fetch('/api/chat/rooms/' + roomParam).catch(() => null);
        const data = res ? await res.json().catch(() => null) : null;
        if (data?.payload?.room) {
          setMessages([]);
          setCurrentRoomId(data.payload.room.roomId);
          setCurrentRoomCode(data.payload.room.inviteCode || '------');
          saveMyRoom(data.payload.room);
        }
        window.history.replaceState({}, '', window.location.pathname);
      })();
    }
  }, [initialRoomId]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleDeleteRoom = useCallback(
    async (roomId: string) => {
      const res = await fetch(`/api/chat/rooms/${roomId}`, {
        method: 'DELETE',
        headers: authHeaders(deviceId),
      }).catch(() => null);
      const data = res ? await res.json().catch(() => null) : null;
      if (data?.payload?.deleted) {
        setMyRooms((prev) => {
          const updated = prev.filter((r) => r.roomId !== roomId);
          localStorage.setItem('myRooms', JSON.stringify(updated));
          return updated;
        });
        loadRooms();
      } else if (String(data?._error || '').startsWith('FORBIDDEN')) {
        alert('방장만 삭제할 수 있어요.');
      }
    },
    [deviceId, loadRooms]
  );

  const handleBubbleClick = useCallback((msg: Message) => {
    setWordPreviewOpen(false);
    setWordPreviewLoading(false);
    setSelectedMessage(msg);
    setSelectedWord(null);
  }, []);

  const handleWordClick = useCallback(async (msg: Message, word: string, anchor: { x: number; y: number }) => {
    setSelectedMessage(msg);
    setSelectedWord({ word });
    setWordPreviewAnchor(anchor);
    setWordPreviewOpen(true);
    setWordPreviewLoading(true);
    const res = await fetch('/api/phrase', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ action: 'getWordData', word }),
    }).catch(() => null);
    const json = res ? await res.json().catch(() => null) : null;
    if (json?.success && json.payload) setSelectedWord(json.payload);
    else setSelectedWord({ word, meaning: '의미를 찾지 못했어요' });
    setWordPreviewLoading(false);
  }, []);

  const closeWordPreview = useCallback(() => {
    setWordPreviewOpen(false);
    setWordPreviewLoading(false);
  }, []);

  const openWordModalFromPreview = useCallback(() => {
    setWordPreviewOpen(false);
    setWordPreviewLoading(false);
  }, []);

  const handlePreviewSpeak = useCallback(() => {
    const w = selectedWord?.word;
    if (!w) return;
    const lang = selectedMessage?.sourceLang === 'ko' ? 'vi-VN' : 'ko-KR';
    speakNow(w, lang);
  }, [selectedWord, selectedMessage]);

  const handleDismissOpportunity = useCallback(async (id: string) => {
    dismissedOppRef.current.add(id);
    setOpportunities((prev) => prev.filter((o) => o.id !== id));
    try {
      await fetch(`${COREHUB_OPP_URL}?id=${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ outcome: 'dismissed', opportunity_id: id }),
      });
    } catch {
      /* fail-soft */
    }
  }, []);

  return (
    <div className="app-shell">
      <BrainHeader
        isRoomMode={isRoomMode || !!currentRoomId}
        onRoomToggle={() => {
          if (currentRoomId) handleExitRoom();
          else setIsRoomMode((prev) => !prev);
        }}
        isTyping={isTyping}
        onClear={async () => {
          if (!currentRoomId) {
            if (!window.confirm('번역 기록을 모두 지울까요?')) return;
            setMessages([]);
            localStorage.removeItem('recentTranslations');
            return;
          }
          if (!window.confirm('이 방의 메시지를 모두 지울까요?')) return;
          await fetch('/api/chat', {
            method: 'POST',
            headers: authHeaders(deviceId, { 'Content-Type': 'application/json; charset=utf-8' }),
            body: JSON.stringify({ action: 'clear', roomId: currentRoomId }),
          }).catch(() => null);
          setMessages([]);
        }}
        onShare={async () => {
          if (currentRoomId) {
            setShareRoomCode(currentRoomCode);
            setShareRoomId(currentRoomId);
            return;
          }
          await navigator.share?.({ title: 'BRAINPOOL', text: 'CORE-RING', url: location.href }).catch(() => {});
        }}
        onInstall={handleInstall}
      />

      <RoomList
        rooms={rooms}
        myRooms={myRooms}
        deviceId={deviceId}
        visible={isRoomMode && !currentRoomId}
        onSelect={(room) => {
          setMessages([]);
          setCurrentRoomId(room.roomId);
          setCurrentRoomCode(room.inviteCode || '------');
          saveMyRoom(room);
          setIsRoomMode(false);
        }}
        onJoinCode={handleJoinByCode}
        onDelete={handleDeleteRoom}
        onCreate={async (title) => {
          const res = await fetch('/api/chat', {
            method: 'POST',
            headers: authHeaders(deviceId, {
              'Content-Type': 'application/json; charset=utf-8',
            }),
            body: JSON.stringify({
              action: 'create',
              title,
              createdBy: deviceId,
              isPublic: true,
            }),
          }).catch(() => null);
          const data = res ? await res.json().catch(() => null) : null;
          if (data?.payload?.room) {
            const room = data.payload.room;
            setMessages([]);
            setCurrentRoomId(room.roomId);
            setCurrentRoomCode(room.inviteCode || '------');
            saveMyRoom(room);
            setIsRoomMode(false);
            loadRooms();
          }
        }}
      />

      <div className={styles.tabs} role="tablist">
        <button
          className={`${styles.tabBtn} ${activeTab === 'ring' ? styles.tabActive : ''}`}
          onClick={() => setActiveTab('ring')}
          role="tab"
          aria-selected={activeTab === 'ring'}
        >
          CoreRing
        </button>
        <button
          className={`${styles.tabBtn} ${activeTab === 'phrase' ? styles.tabActive : ''}`}
          onClick={() => setActiveTab('phrase')}
          role="tab"
          aria-selected={activeTab === 'phrase'}
        >
          CorePhrase
        </button>
        <button
          className={`${styles.tabBtn} ${activeTab === 'kiip' ? styles.tabActive : ''}`}
          onClick={() => setActiveTab('kiip')}
          role="tab"
          aria-selected={activeTab === 'kiip'}
        >
          KIIP 연습
        </button>
      </div>

      <div className={styles.main} ref={chatRef}>
        {activeTab === 'phrase' ? (
          <CorePhrase userId={deviceId} />
        ) : activeTab === 'kiip' ? (
          <KiipPractice deviceId={deviceId} />
        ) : (
          <>
            <OpportunityBanner items={opportunities} onDismiss={handleDismissOpportunity} />
            {showDaily && !messages.length && (
              <div className={styles.daily}>
                <div className={styles.dailyWord}>{dailyWord.word}</div>
                <div className={styles.dailyMeaning}>{dailyWord.meaning}</div>
                {dailyWord.usage && <div className={styles.dailyUsage}>{dailyWord.usage}</div>}
                {dailyWord.culturalNote && (
                  <div className={styles.dailyNote}>{dailyWord.culturalNote}</div>
                )}
              </div>
            )}
            {currentRoomId && (
              <RoomBar
                roomId={currentRoomId}
                roomCode={currentRoomCode}
                onExit={handleExitRoom}
                onShare={() => {
                  setShareRoomCode(currentRoomCode);
                  setShareRoomId(currentRoomId);
                }}
              />
            )}
            {showRoomBanner && !currentRoomId && !isRoomMode && (
              <div className={styles.roomBanner}>
                양방향 대화가 감지됐어요. 방을 만들어 대화를 이어가 보세요.
                <button type="button" onClick={() => setIsRoomMode(true)}>
                  방 만들기
                </button>
              </div>
            )}
            <div className={styles.messages}>
              {messages.map((m) => (
                <ChatBubble
                  key={m.messageId}
                  original={m.original}
                  translated={m.translated}
                  sourceLang={m.sourceLang}
                  targetLang={m.targetLang}
                  emotion={m.emotion}
                  riskScore={m.riskScore}
                  timestamp={m.timestamp}
                  deviceId={deviceId}
                  messageId={m.messageId}
                  isFirstLang={!firstLanguage || m.sourceLang === firstLanguage}
                  audioUrl={m.audioUrl}
                  onClick={() => handleBubbleClick(m)}
                  onWordClick={(word, anchor) => {
                    void handleWordClick(m, word, anchor);
                  }}
                />
              ))}
            </div>
          </>
        )}

      </div>

      <div style={{ display: 'none' }}>
        <div
          aria-label="서비스 소개"
          style={{
            position: 'absolute',
            width: 1,
            height: 1,
            padding: 0,
            margin: -1,
            overflow: 'hidden',
            clip: 'rect(0, 0, 0, 0)',
            whiteSpace: 'nowrap',
            border: 0,
          }}
        >
          <h2 style={{ fontSize: 14, margin: '12px 0 8px' }}>한국어 베트남어 번역기 — CoreRing</h2>
          <p style={{ margin: '0 0 12px' }}>
            CoreRing(코어링)은 한국어와 베트남어를 양방향으로 번역하는 <b>무료 번역기</b>입니다.
            표준어는 물론 <b>사투리·방언 번역</b>까지 지원하고, 채팅방에서 나누는 대화는 자동으로
            상대 언어로 번역돼요. 회원가입 없이 누구나 사용할 수 있어요.
          </p>
          <h3 style={{ fontSize: 13, margin: '16px 0 6px' }}>이렇게 사용하세요</h3>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            <li>한국어로 쓰면 베트남어로, 베트남어로 쓰면 한국어로 즉시 번역</li>
            <li>사투리·방언 표현까지 함께 번역 (예: 남부에서는 chào 만으로도 자연스러운 인사)</li>
            <li>채팅방을 만들면 대화가 자동 번역되어 친구와 공유</li>
            <li>자주 쓰는 인사·표현을 CorePhrase로 저장해서 학습</li>
          </ul>
          <h3 style={{ fontSize: 13, margin: '16px 0 6px' }}>자주 묻는 질문</h3>
          <p style={{ margin: '0 0 6px' }}>
            <b>Q. 회원가입이 필요한가요?</b>
            <br />
            필요 없어요. 접속하면 바로 번역기를 사용할 수 있어요.
          </p>
          <p style={{ margin: '0 0 6px' }}>
            <b>Q. 사투리도 번역되나요?</b>
            <br />
            네. 한국어 사투리와 베트남어 지역 표현을 구분해서 번역하고 의미를 함께 알려드려요.
          </p>
          <p style={{ margin: 0 }}>
            <b>Q. 언제 사용하면 좋나요?</b>
            <br />
            한국어 베트남어 번역, 베트남어 인사 표현 확인, 채팅 대화 번역이 필요할 때 언제든 무료로 이용하세요.
          </p>
        </div>
      </div>

      {activeTab === 'ring' && (
        <>
          {sendError && (
            <div className={styles.sendError} role="alert">
              {sendError}
            </div>
          )}
          {updateAvailable && (
            <div className={styles.updateBanner} role="status">
              <span>새 버전이 준비됐어요. 작성 중인 글은 자동 저장되지 않으니, 전송이 끝난 뒤 새로고침해 주세요.</span>
              <button type="button" onClick={applyUpdate}>새로고침</button>
            </div>
          )}
          <ChatInput onSend={handleSend} onTypingChange={setIsTyping} />
        </>
      )}

      <WordPreviewSheet
        open={wordPreviewOpen}
        word={selectedWord?.word || selectedWord?.lemma || ''}
        meaning={selectedWord?.meaning}
        isUnknown={!wordPreviewLoading && !!selectedWord && !selectedWord?.meaning}
        contextLine={selectedMessage?.original}
        loading={wordPreviewLoading}
        anchor={wordPreviewAnchor}
        onClose={closeWordPreview}
        onDetail={openWordModalFromPreview}
        onSpeak={handlePreviewSpeak}
      />

      <WordModal
        data={
          selectedMessage && !wordPreviewOpen
            ? {
                sentence: selectedMessage.original,
                translated: selectedMessage.translated,
                sourceLang: selectedMessage.sourceLang,
                emotion: selectedMessage.emotion,
                riskScore: selectedMessage.riskScore,
                intent: selectedMessage.intent,
                culturalNote: selectedMessage.culturalNote,
                sessionId: currentRoomId || undefined,
                wordDetail: selectedWord || undefined,
              }
            : null
        }
        userId={deviceId}
        onClose={() => {
          setSelectedMessage(null);
          setSelectedWord(null);
          setWordPreviewOpen(false);
          setWordPreviewLoading(false);
        }}
      />

      {shareRoomCode && shareRoomId && (
        <ShareRoomModal
          roomId={shareRoomId}
          roomCode={shareRoomCode}
          onClose={() => {
            setShareRoomCode(null);
            setShareRoomId(null);
          }}
        />
      )}

      {showIOSGuide && (
        <div
          style={{
            position: 'fixed',
            bottom: 80,
            left: '50%',
            transform: 'translateX(-50%)',
            background: 'var(--color-surface)',
            padding: 16,
            borderRadius: 12,
            zIndex: 50,
          }}
        >
          <p>iOS: 공유 → 홈 화면에 추가</p>
          <button
            onClick={() => setShowIOSGuide(false)}
            style={{ background: 'transparent', border: 'none', cursor: 'pointer' }}
          >
            닫기
          </button>
        </div>
      )}
    </div>
  );
}
