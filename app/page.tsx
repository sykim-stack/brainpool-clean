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
import NicknameModal from '@/components/NicknameModal';
import AppHandoffButtons from '@/components/AppHandoffButtons';
import { speakNow } from '@/lib/tts';
import styles from './page.module.css';
import { FAQ_ITEMS } from '@/lib/seo/shared';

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
  nickname?: string;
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
// 옛 바닐라 JS(public/js/rooms.js)와 같은 키 — 기존 닉네임이 그대로 살아난다.
const NICKNAME_KEY = 'cr_nickname';

function readNickname(): string {
  if (typeof window === 'undefined') return '';
  return (localStorage.getItem(NICKNAME_KEY) || '').trim().slice(0, 20);
}
const OWNER_KEY = 'corenull_owner_key';

function readOwnerKey(): string {
  if (typeof window === 'undefined') return '';
  return localStorage.getItem(OWNER_KEY)?.trim() || '';
}

// 로그인리스 오너 발급: CoreNull과 같은 키(corenull_owner_key)를 첫 사용 때
// 만들어 저장한다. 이 키가 facts/opportunities의 owner로 공유돼, 로그인 없이도
// CoreRing 사용이 같은 사람으로 이어진다.
function ensureOwnerKey(): string {
  const existing = readOwnerKey();
  if (existing) return existing;
  const fresh = crypto.randomUUID();
  try {
    localStorage.setItem(OWNER_KEY, fresh);
  } catch {
    // 저장 불가 환경에서는 이번 화면에서만 쓰는 키로 둔다.
  }
  return fresh;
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

export default function Home({ initialRoomId }: { initialRoomId?: string } = {}) {
  const [messages, setMessages] = useState<Message[]>([]);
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
  const [nickname, setNickname] = useState('');
  const [nicknameModalMode, setNicknameModalMode] = useState<'required' | 'change' | null>(null);
  const pendingRoomActionRef = useRef<(() => void) | null>(null);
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
  const [deeplinkQuery, setDeeplinkQuery] = useState('');
  const deeplinkHandledRef = useRef(false);
  const dismissedOppRef = useRef<Set<string>>(new Set());
  const claimedDeviceRef = useRef(false);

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
    ensureOwnerKey();
    setDeviceId(readOrCreateDeviceId());
    setNickname(readNickname());
  }, []);

  // 딥링크(?q=단어): KIIP 학습 등에서 넘어온 단어를 입력칸에 채우고 바로 번역한다.
  // deviceId가 준비된 뒤 한 번만 실행하고, 새로고침 때 재번역되지 않게 q만 주소에서 지운다.
  useEffect(() => {
    if (!deviceId || deeplinkHandledRef.current) return;
    const params = new URLSearchParams(window.location.search);
    const q = (params.get('q') || '').trim().slice(0, 500);
    if (!q) return;
    deeplinkHandledRef.current = true;
    setActiveTab('ring');
    setDeeplinkQuery(q);
    params.delete('q');
    const rest = params.toString();
    window.history.replaceState({}, '', window.location.pathname + (rest ? `?${rest}` : ''));
  }, [deviceId]);

  // 기기가 만든 방을 오너에게 연결한다(멱등). deviceId+owner가 준비되면 한 번만.
  useEffect(() => {
    if (!deviceId || claimedDeviceRef.current) return;
    const ownerKey = ensureOwnerKey();
    if (!ownerKey) return;
    claimedDeviceRef.current = true;
    fetch('/api/identity/claim-device', {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'x-owner-key': ownerKey },
      body: JSON.stringify({ device_id: deviceId }),
    }).catch(() => {
      // 연결 실패해도 번역 흐름은 막지 않는다. 다음 방문 때 다시 시도된다.
    });
  }, [deviceId]);

  // 방 생성/입장 게이트: 닉네임이 없으면 모달을 먼저 띄우고, 확인 후 원래 동작을 이어간다.
  const ensureNickname = useCallback((action: () => void) => {
    const existing = readNickname();
    if (existing) {
      setNickname(existing);
      action();
      return;
    }
    pendingRoomActionRef.current = action;
    setNicknameModalMode('required');
  }, []);

  const handleNicknameConfirm = useCallback((name: string) => {
    const trimmed = name.trim().slice(0, 20);
    if (!trimmed) return;
    localStorage.setItem(NICKNAME_KEY, trimmed);
    setNickname(trimmed);
    setNicknameModalMode(null);
    const pending = pendingRoomActionRef.current;
    pendingRoomActionRef.current = null;
    pending?.();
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
            nickname: m.nickname || undefined,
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
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: authHeaders(deviceId, {
        'Content-Type': 'application/json; charset=utf-8',
      }),
      body: JSON.stringify({
        action: 'send',
        roomId,
        userId: deviceId,
        nickname: readNickname() || undefined,
        original: text,
        analyze: true,
      }),
    }).catch(() => null);
    const data = res ? await res.json().catch(() => null) : null;
    if (data?._error === 'ROOM_DELETED') {
      alert('이 방은 삭제되었습니다.');
      handleExitRoom();
    }
  };

  const handleSend = useCallback(
    async (text: string) => {
      setIsLoading(true);
      if (!currentRoomId) {
        try {
          const res = await fetch('/api/brainpool', {
            method: 'POST',
            headers: authHeaders(deviceId, {
              'Content-Type': 'application/json; charset=utf-8',
            }),
            body: JSON.stringify({ text, device_id: deviceId }),
          }).catch(() => null);
          const data = res ? await res.json().catch(() => null) : null;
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
        } catch {}
        setIsLoading(false);
        return;
      }
      await sendMessageToRoom(currentRoomId, text);
      window.setTimeout(() => refreshOpportunities(readOwnerKey() || deviceId), 1800);
      setIsLoading(false);
    },
    [currentRoomId, deviceId, refreshOpportunities]
  );

  const handleJoinByCode = useCallback(
    (inviteCode: string) => {
      ensureNickname(async () => {
        const res = await fetch('/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
          body: JSON.stringify({
            action: 'join',
            inviteCode,
            nickname: readNickname() || undefined,
          }),
        }).catch(() => null);
        const data = res ? await res.json().catch(() => null) : null;
        if (data?.payload?.room) {
          setCurrentRoomId(data.payload.room.roomId);
          setCurrentRoomCode(data.payload.room.inviteCode || '------');
          saveMyRoom(data.payload.room);
          setIsRoomMode(false);
        } else alert('방을 찾을 수 없습니다. 코드를 확인해주세요.');
      });
    },
    [ensureNickname]
  );

  useEffect(() => {
    if (initialRoomId) {
      ensureNickname(() => {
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
      });
      return;
    }
    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    const roomParam = params.get('room');
    if (code) {
      handleJoinByCode(code.toUpperCase());
      window.history.replaceState({}, '', window.location.pathname);
    } else if (roomParam) {
      ensureNickname(() => {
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
      });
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
          ensureNickname(() => {
            setMessages([]);
            setCurrentRoomId(room.roomId);
            setCurrentRoomCode(room.inviteCode || '------');
            saveMyRoom(room);
            setIsRoomMode(false);
          });
        }}
        onJoinCode={handleJoinByCode}
        onDelete={handleDeleteRoom}
        onCreate={(title, isPublic) => {
          ensureNickname(async () => {
          const res = await fetch('/api/chat', {
            method: 'POST',
            headers: authHeaders(deviceId, {
              'Content-Type': 'application/json; charset=utf-8',
            }),
            body: JSON.stringify({
              action: 'create',
              title,
              createdBy: deviceId,
              nickname: readNickname() || undefined,
              isPublic: isPublic === true,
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
          });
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

      <AppHandoffButtons />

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
                nickname={nickname || '익명'}
                onNicknameClick={() => setNicknameModalMode('change')}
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
                  nickname={
                    m.nickname ||
                    (currentRoomId && deviceId && m.userId === deviceId
                      ? nickname || undefined
                      : undefined)
                  }
                  isMine={!!deviceId && m.userId === deviceId}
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

        {/* 검색용 소개 문서 — 사용자에게 노출하지 않음 (sr-only) */}
        <section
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
          <h1>베트남어 번역기 CoreRing — 한국어 베트남어 무료 번역</h1>
          <p>
            CoreRing(코어링)은 한국어와 베트남어를 양방향으로 번역하는 <b>무료 베트남어 번역기</b>입니다.
            한국어를 베트남어로, 베트남어를 한국어로 즉시 번역하고, 표준어뿐 아니라
            <b>베트남 사투리·방언 번역</b>과 한국어 사투리 표현까지 반영해 의미를 함께 알려줍니다.
            회원가입 없이 누구나 바로 사용할 수 있습니다.
          </p>
          <h2>코어링이 다른 점</h2>
          <ul>
            <li><b>사투리까지 번역</b> — 베트남 남부·중부·북부 표현과 한국어 사투리를 구분해 지역별 뉘앙스 차이를 알려줘요. 예: 남부에서는 chào 만으로도 자연스러운 인사예요.</li>
            <li><b>위험지수바</b> — 번역 문장이 상대에게 오해를 살 수 있는지 위험도를 막대로 보여주고, 더 부드러운 표현을 제안해요.</li>
            <li><b>학습 모달</b> — 번역 결과에서 단어를 눌러 뜻과 쓰임을 확인하고, 자주 쓰는 표현은 CorePhrase에 저장해 익혀요.</li>
            <li><b>음성 입력과 자동완성</b> — 한국어·베트남어 음성 입력 전환과 성조 입력 자동완성으로 빠르게 써요.</li>
            <li><b>KIIP 연습</b> — 사회통합프로그램(KIIP) 연습 탭에서 한국어 학습까지 함께 할 수 있어요.</li>
          </ul>
          <h2>한국어 베트남어 번역, 이렇게 사용하세요</h2>
          <ul>
            <li>한국어로 쓰면 베트남어로, 베트남어로 쓰면 한국어로 즉시 번역</li>
            <li>채팅방을 만들면 한국어·베트남어 대화가 자동 번역되어 친구, 가족과 공유</li>
            <li>베트남어 인사말과 일상 표현을 자연스러운 현지 표현으로 번역</li>
          </ul>
          <h2>자주 묻는 질문</h2>
          {FAQ_ITEMS.map((item) => (
            <p key={item.question}>
              <b>Q. {item.question}</b>
              <br />
              {item.answer}
            </p>
          ))}
        </section>
      </div>

      {activeTab === 'ring' && (
        <ChatInput onSend={handleSend} onTypingChange={setIsTyping} initialText={deeplinkQuery} />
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

      {nicknameModalMode && (
        <NicknameModal
          mode={nicknameModalMode}
          initialValue={nickname}
          onConfirm={handleNicknameConfirm}
          onCancel={
            nicknameModalMode === 'change'
              ? () => setNicknameModalMode(null)
              : undefined
          }
        />
      )}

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
                    <button onClick={() => setShowIOSGuide(false)} style={{ background: 'transparent', border: 'none', cursor: 'pointer' }}>
                      닫기
                    </button>
                  </div>
                )}
              </div>
            );
          }
