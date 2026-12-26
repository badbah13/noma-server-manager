import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ConsoleLine } from '@noma/shared';
import { apiDelete, apiGet, apiPost, errorText, useNomaEvent } from '../api';
import { useApp } from '../app-context';
import { Badge, Btn, StatusBadge, toast } from '../ui';

const LEVEL_FILTERS: Array<{ id: string; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'info', label: 'Info' },
  { id: 'warn', label: 'Warnings' },
  { id: 'error', label: 'Errors' },
  { id: 'chat', label: 'Chat' },
  { id: 'command', label: 'Commands' },
];

function time(ts: number): string {
  const d = new Date(ts);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
}

export function ConsolePage(): ReactNode {
  const app = useApp();
  const selected = app.selected!;
  const serverId = selected.server.id;
  const [lines, setLines] = useState<ConsoleLine[]>([]);
  const [search, setSearch] = useState('');
  const [level, setLevel] = useState('all');
  const [autoScroll, setAutoScroll] = useState(true);
  const [command, setCommand] = useState('');
  const [sending, setSending] = useState(false);
  const historyRef = useRef<string[]>([]);
  const historyIndexRef = useRef<number>(-1);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLines([]);
    apiGet<{ lines: ConsoleLine[]; lastSeq: number; running: boolean }>(`/api/servers/${serverId}/console?limit=1500`)
      .then((res) => {
        if (!cancelled) setLines(res.lines);
      })
      .catch((e: unknown) => {
        if (!cancelled) toast(errorText(e), 'error');
      });
    return () => {
      cancelled = true;
    };
  }, [serverId]);

  useNomaEvent((event) => {
    if (event.type === 'server:console' && event.data.serverId === serverId) {
      setLines((prev) => {
        const last = prev[prev.length - 1];
        if (last && event.data.line.seq <= last.seq) return prev;
        const next = [...prev, event.data.line];
        return next.length > 2500 ? next.slice(-2000) : next;
      });
    } else if (event.type === 'server:console-cleared' && event.data.serverId === serverId) {
      setLines([]);
    }
  });

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return lines.filter((l) => {
      if (level !== 'all' && l.level !== level) return false;
      if (q && !l.raw.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [lines, level, search]);

  const shown = filtered.length > 1500 ? filtered.slice(-1500) : filtered;

  useEffect(() => {
    if (!autoScroll) return;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [shown.length, autoScroll]);

  const send = async () => {
    const cmd = command.trim();
    if (!cmd || sending) return;
    setSending(true);
    try {
      await apiPost<{ sent: boolean; message: string }>(`/api/servers/${serverId}/commands`, { command: cmd });
      historyRef.current = [...historyRef.current.filter((h) => h !== cmd).slice(-49), cmd];
      historyIndexRef.current = -1;
      setCommand('');
    } catch (e) {
      toast(errorText(e), 'error');
    } finally {
      setSending(false);
    }
  };

  const running = selected.runtime.status === 'online' || selected.runtime.status === 'starting';

  return (
    <>
      <div className="page-head">
        <div>
          <div className="row gap8 wrap">
            <div className="page-title">Console</div>
            <StatusBadge status={selected.runtime.status} />
            {selected.runtime.playersOnline.length > 0 ? <Badge level="ok">{selected.runtime.playersOnline.length} online</Badge> : null}
          </div>
          <div className="page-sub">Real output from the Minecraft server process. Commands are sent to the Minecraft console only; they are not OS commands.</div>
        </div>
        <div className="row gap8 wrap">
          <Btn small onClick={() => void window.noma?.copy(filtered.map((l) => `[${time(l.ts)}] ${l.raw}`).join('\n'))} disabled={filtered.length === 0}>
            Copy output
          </Btn>
          <Btn
            small
            onClick={() => {
              void apiDelete(`/api/servers/${serverId}/console`)
                .then(() => {
                  setLines([]);
                  toast('Console display cleared. The log files on disk are kept.', 'info');
                })
                .catch((e: unknown) => toast(errorText(e), 'error'));
            }}
          >
            Clear display
          </Btn>
        </div>
      </div>

      {!running ? (
        <div className="notice info small">
          The server is {selected.runtime.status === 'crashed' ? 'crashed' : 'offline'}. The console shows the last output from this session. Start the server on the Overview page to send
          commands.
        </div>
      ) : null}

      <div className="console">
        <div className="console-toolbar">
          <input className="input" placeholder="Search logs..." value={search} onChange={(e) => setSearch(e.target.value)} style={{ maxWidth: 260 }} />
          {LEVEL_FILTERS.map((f) => (
            <button key={f.id} className={`btn small ${level === f.id ? 'primary' : 'ghost'}`} onClick={() => setLevel(f.id)}>
              {f.label}
            </button>
          ))}
          <span className="grow" />
          <button className={`btn small ${autoScroll ? 'primary' : ''}`} onClick={() => setAutoScroll((v) => !v)} title="Pause or resume automatic scrolling">
            {autoScroll ? 'Auto-scroll: on' : 'Auto-scroll: paused'}
          </button>
          <span className="small faint">
            {shown.length} / {lines.length} lines
          </span>
        </div>
        <div className="console-lines" ref={scrollRef}>
          {shown.length === 0 ? (
            <div className="line system">
              {lines.length === 0 ? (running ? 'Waiting for server output...' : 'No console output yet. Start the server to see live output.') : 'No lines match the filter.'}
            </div>
          ) : (
            shown.map((l) => (
              <div key={l.seq} className={`line ${l.level}`}>
                {l.stream === 'system' || l.level === 'command' ? <span className="ts">[{time(l.ts)}]</span> : null}
                {l.level === 'command' ? `> ${l.text}` : l.text}
              </div>
            ))
          )}
        </div>
        <div className="console-input">
          <input
            value={command}
            onChange={(e) => {
              setCommand(e.target.value);
              historyIndexRef.current = -1;
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                void send();
              } else if (e.key === 'ArrowUp') {
                const h = historyRef.current;
                if (h.length === 0) return;
                e.preventDefault();
                historyIndexRef.current = historyIndexRef.current < 0 ? h.length - 1 : Math.max(0, historyIndexRef.current - 1);
                setCommand(h[historyIndexRef.current] ?? '');
              } else if (e.key === 'ArrowDown') {
                const h = historyRef.current;
                if (historyIndexRef.current < 0) return;
                e.preventDefault();
                historyIndexRef.current += 1;
                if (historyIndexRef.current >= h.length) {
                  historyIndexRef.current = -1;
                  setCommand('');
                } else {
                  setCommand(h[historyIndexRef.current] ?? '');
                }
              }
            }}
            placeholder={running ? 'Type a Minecraft command, for example: say Hello players' : 'Start the server to send commands'}
            disabled={!running}
            aria-label="Minecraft command"
            spellCheck={false}
          />
          <Btn variant="primary" onClick={() => void send()} disabled={!running || sending || command.trim() === ''}>
            Send
          </Btn>
        </div>
      </div>
      <p className="small faint" style={{ marginTop: 8 }}>
        Only Minecraft server commands are accepted here (for example say, whitelist, op, save-all, stop). Shell commands such as cmd, powershell or bash are rejected by the manager.
      </p>
    </>
  );
}
