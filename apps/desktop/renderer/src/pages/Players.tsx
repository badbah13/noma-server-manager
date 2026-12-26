import { useMemo, useState, type ReactNode } from 'react';
import type { InventorySlot, PlayerAction, PlayerEntry } from '@noma/shared';
import { apiGet, apiPost, errorText, useLoad, useNomaEvent } from '../api';
import { useApp } from '../app-context';
import { Badge, Btn, Card, Empty, ErrorNote, Field, Modal, Notice, Spinner, when } from '../ui';

type ModalState =
  | { kind: 'ban' | 'kick'; player: string; title: string }
  | { kind: 'teleport'; player: string; title: string }
  | { kind: 'give'; player: string; title: string }
  | { kind: 'inventory'; player: string; title: string }
  | { kind: 'delete'; player: string; title: string };

interface InventoryView {
  player: string;
  uuid: string;
  running: boolean;
  slots: InventorySlot[];
  filePath: string;
}

interface CommandReply {
  sent: boolean;
  command: string;
  reply: string;
  message: string;
}

function SlotRow(props: {
  slot: InventorySlot;
  disabled: boolean;
  busy: boolean;
  onSave: (index: number, itemId: string, count: string) => void;
  onClear: (index: number) => void;
}): ReactNode {
  const [itemId, setItemId] = useState(props.slot.id);
  const [count, setCount] = useState(String(props.slot.count));
  return (
    <tr>
      <td className="mono small">{props.slot.slot}</td>
      <td>
        <input className="input" style={{ minWidth: 190 }} value={itemId} onChange={(e) => setItemId(e.target.value)} disabled={props.disabled || props.busy} maxLength={100} spellCheck={false} />
      </td>
      <td>
        <input className="input" style={{ width: 72 }} value={count} onChange={(e) => setCount(e.target.value.replace(/[^0-9]/g, '').slice(0, 3))} disabled={props.disabled || props.busy} />
      </td>
      <td className="small muted">{props.slot.name ?? '—'}</td>
      <td>
        <div className="actions-cell">
          <Btn small variant="primary" disabled={props.disabled || props.busy} onClick={() => props.onSave(props.slot.index, itemId.trim(), count.trim())}>
            Save
          </Btn>
          <Btn small variant="danger" disabled={props.disabled || props.busy} onClick={() => props.onClear(props.slot.index)}>
            Clear slot
          </Btn>
        </div>
      </td>
    </tr>
  );
}

export function PlayersPage(): ReactNode {
  const app = useApp();
  const selected = app.selected!;
  const server = selected.server;
  const running = selected.runtime.status === 'online' || selected.runtime.status === 'starting';
  const anyRunning = running || selected.runtime.status === 'stopping';
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [modal, setModal] = useState<ModalState | null>(null);
  const [reason, setReason] = useState('');
  const [destination, setDestination] = useState('');
  const [giveItem, setGiveItem] = useState('minecraft:diamond');
  const [giveCount, setGiveCount] = useState('1');
  const [giveTarget, setGiveTarget] = useState('');
  const [inventory, setInventory] = useState<InventoryView | null>(null);
  const [inventoryMessage, setInventoryMessage] = useState<string | null>(null);

  const list = useLoad<{ players: PlayerEntry[]; online: string[] }>(() => apiGet(`/api/servers/${server.id}/players`, 60_000), [server.id, server.installed]);
  // The players endpoint rescans the player files on every call, so it is reloaded when the online list in a status update
  // differs from the list on screen (not on every event, which would loop).
  useNomaEvent((event) => {
    if (event.type === 'server:status' && event.data.serverId === server.id) {
      const a = event.data.playersOnline.join(',');
      const b = (list.data?.online ?? []).join(',');
      if (a !== b) void list.reload();
    }
  });

  const players = list.data?.players ?? [];
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return players;
    return players.filter((p) => p.name.toLowerCase().includes(q) || (p.uuid ?? '').toLowerCase().includes(q));
  }, [players, search]);

  const reloadPlayers = async () => {
    const refresh = await apiGet<{ players: PlayerEntry[]; online: string[] }>(`/api/servers/${server.id}/players`, 60_000);
    list.setData(refresh);
  };

  const run = async (action: PlayerAction, name: string, extra: { reason?: string; destination?: string } = {}) => {
    setBusy(`${action}:${name}`);
    setError(null);
    setNotice(null);
    try {
      const res = await apiPost<CommandReply>(`/api/servers/${server.id}/players/${action}`, { name, ...extra });
      setModal(null);
      setReason('');
      setDestination('');
      setNotice(res.reply ? `Server reply: ${res.reply}` : res.message || `Command sent: ${res.command}`);
      await reloadPlayers();
      if (action === 'whitelist-add' || action === 'op' || action === 'ban') setNewName('');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const runCommand = async (action: 'ban' | 'unban' | 'kick' | 'give', name: string, extra: { reason?: string; item?: string; count?: number } = {}) => {
    setBusy(`${action}:${name}`);
    setError(null);
    setNotice(null);
    try {
      const res = await apiPost<CommandReply>(`/api/servers/${server.id}/players/command`, { action, name, ...extra });
      setModal(null);
      setReason('');
      setNotice(res.reply ? `Server reply: ${res.reply}` : res.message || `Command sent: ${res.command}`);
      await reloadPlayers();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const loadInventory = async (name: string) => {
    setInventory(null);
    setInventoryMessage(null);
    setBusy(`inventory:${name}`);
    setError(null);
    try {
      setInventory(await apiGet<InventoryView>(`/api/servers/${server.id}/players/${name}/inventory`, 30_000));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const editInventory = async (name: string, body: { index: number; itemId?: string; count?: number; clear?: boolean }) => {
    setBusy(`inventory-edit:${name}`);
    setError(null);
    try {
      const res = await apiPost<InventoryView & { backupDir: string; message: string }>(`/api/servers/${server.id}/players/${name}/inventory`, body);
      setInventory({ player: name, uuid: res.uuid, running: res.running, slots: res.slots, filePath: res.filePath });
      setInventoryMessage(res.message);
      setNotice(res.message);
      await reloadPlayers();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const deletePlayerData = async (name: string) => {
    setBusy(`delete:${name}`);
    setError(null);
    setNotice(null);
    try {
      const res = await apiPost<{ deleted: string[]; backupDir: string; message: string }>(`/api/servers/${server.id}/players/${name}/delete`, { confirm: true });
      setModal(null);
      setNotice(res.message);
      await reloadPlayers();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const openModal = (kind: ModalState['kind'], player: string) => {
    setError(null);
    setReason('');
    setDestination('');
    if (kind === 'ban') setModal({ kind, player, title: `Ban ${player}` });
    else if (kind === 'kick') setModal({ kind, player, title: `Kick ${player}` });
    else if (kind === 'teleport') {
      setDestination('');
      setModal({ kind, player, title: `Teleport ${player}` });
    } else if (kind === 'give') {
      setGiveItem('minecraft:diamond');
      setGiveCount('1');
      setGiveTarget(player);
      setModal({ kind, player, title: `Give an item to ${player}` });
    } else if (kind === 'inventory') {
      setModal({ kind, player, title: `Inventory of ${player}` });
      void loadInventory(player);
    } else {
      setModal({ kind, player, title: `Delete player data of ${player}` });
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-title">Players</div>
          <div className="page-sub">Whitelist, operators and bans come from the real server files. Kick, ban, unban and give are real Minecraft console commands. Inventory edits and player data delete change the player files on disk.</div>
        </div>
        <Btn small onClick={() => void list.reload()} disabled={list.loading}>
          Refresh
        </Btn>
      </div>

      {error ? <ErrorNote message={error} /> : null}
      {notice ? <Notice level="ok">{notice}</Notice> : null}
      {list.error ? <ErrorNote message={list.error} onRetry={() => void list.reload()} /> : null}
      {!running ? (
        <Notice level="info">
          <span className="small">The server is offline. You can see known players from the server files. Kick, ban, unban and give need a running server. Inventory edits and player data delete need a stopped server.</span>
        </Notice>
      ) : (
        <Notice level="info">
          <span className="small">Inventory edits and player data delete need the server stopped. Stop the server first, then open the inventory or delete data.</span>
        </Notice>
      )}

      <Card title="Add or change a player" subtitle="Enter a Minecraft player name (2–16 characters: letters, numbers and underscore).">
        <div className="row gap8 wrap">
          <input className="input" style={{ maxWidth: 260 }} placeholder="Player name" value={newName} onChange={(e) => setNewName(e.target.value)} maxLength={16} spellCheck={false} />
          <Btn variant="primary" disabled={!running || newName.trim().length < 2 || busy !== null} onClick={() => void run('whitelist-add', newName.trim())}>
            Whitelist
          </Btn>
          <Btn disabled={!running || newName.trim().length < 2 || busy !== null} onClick={() => void run('op', newName.trim())}>
            OP
          </Btn>
          <Btn variant="danger" disabled={!running || newName.trim().length < 2 || busy !== null} onClick={() => openModal('ban', newName.trim())}>
            Ban
          </Btn>
        </div>
      </Card>

      <Card
        title={`Known players (${players.length})`}
        subtitle="Online status comes from real join/leave messages and the server list. Last seen and playtime come from the vanilla player data when available."
        actions={<input className="input" style={{ width: 200 }} placeholder="Search players..." value={search} onChange={(e) => setSearch(e.target.value)} />}
      >
        {list.loading && !list.data ? (
          <Spinner label="Reading player files..." />
        ) : filtered.length === 0 ? (
          <Empty title={players.length === 0 ? 'No players found yet' : 'No players match your search'}>
            {players.length === 0 ? <p>Players appear here after they join, or after you add them to the whitelist.</p> : null}
          </Empty>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Player</th>
                  <th>Status</th>
                  <th>UUID</th>
                  <th>OP</th>
                  <th>Whitelist</th>
                  <th>Banned</th>
                  <th>Last seen</th>
                  <th>Playtime</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((p) => (
                  <tr key={p.name}>
                    <td>
                      <strong>{p.name}</strong>
                    </td>
                    <td>{p.online ? <Badge level="ok">Online</Badge> : <Badge>Offline</Badge>}</td>
                    <td className="mono small">{p.uuid ?? '—'}</td>
                    <td>{p.op ? <Badge level="accent">OP{p.opLevel ? ` ${p.opLevel}` : ''}</Badge> : <span className="faint">—</span>}</td>
                    <td>{p.whitelisted ? <Badge level="ok">Yes</Badge> : <span className="faint">—</span>}</td>
                    <td>
                      {p.banned ? (
                        <Badge level="error" title={p.banReason ?? undefined}>
                          Yes
                        </Badge>
                      ) : (
                        <span className="faint">—</span>
                      )}
                    </td>
                    <td className="small muted">{when(p.lastSeen)}</td>
                    <td className="small muted">{p.playtimeSeconds === null ? '—' : `${Math.round(p.playtimeSeconds / 3600)} h`}</td>
                    <td>
                      <div className="actions-cell">
                        {!p.whitelisted ? (
                          <Btn small disabled={!running || busy !== null} onClick={() => void run('whitelist-add', p.name)} title="whitelist add">
                            Whitelist
                          </Btn>
                        ) : (
                          <Btn small disabled={!running || busy !== null} onClick={() => void run('whitelist-remove', p.name)} title="whitelist remove">
                            Remove Whitelist
                          </Btn>
                        )}
                        {!p.op ? (
                          <Btn small disabled={!running || busy !== null} onClick={() => void run('op', p.name)}>
                            OP
                          </Btn>
                        ) : (
                          <Btn small disabled={!running || busy !== null} onClick={() => void run('deop', p.name)}>
                            De-OP
                          </Btn>
                        )}
                        {!p.banned ? (
                          <Btn small variant="danger" disabled={!running || busy !== null} onClick={() => openModal('ban', p.name)}>
                            Ban
                          </Btn>
                        ) : (
                          <Btn small disabled={!running || busy !== null} onClick={() => void runCommand('unban', p.name)}>
                            Unban
                          </Btn>
                        )}
                        {p.online ? (
                          <>
                            <Btn small disabled={!running || busy !== null} onClick={() => openModal('kick', p.name)}>
                              Kick
                            </Btn>
                            <Btn small disabled={!running || busy !== null} onClick={() => openModal('teleport', p.name)}>
                              Teleport
                            </Btn>
                          </>
                        ) : null}
                        <Btn small disabled={!running || busy !== null} onClick={() => openModal('give', p.name)}>
                          Give item
                        </Btn>
                        <Btn small disabled={busy !== null} onClick={() => openModal('inventory', p.name)}>
                          Inventory
                        </Btn>
                        <Btn small variant="danger" disabled={busy !== null} onClick={() => openModal('delete', p.name)}>
                          Delete data
                        </Btn>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="small faint" style={{ marginBottom: 0 }}>
          {server.type === 'bedrock'
            ? 'Playtime statistics are not available for Bedrock servers. Online status and the player list come from the real server output and allowlist files.'
            : 'Playtime uses the vanilla statistics files (custom stat "play_time"). It is only available for players who have played on this world.'}
        </p>
      </Card>

      {modal?.kind === 'ban' ? (
        <Modal
          title={modal.title}
          onClose={() => setModal(null)}
          footer={
            <>
              <Btn onClick={() => setModal(null)}>Cancel</Btn>
              <Btn variant="danger" disabled={busy !== null} onClick={() => void runCommand('ban', modal.player, { reason: reason.trim() || undefined })}>
                Ban player
              </Btn>
            </>
          }
        >
          <p style={{ marginTop: 0 }}>
            This runs the Minecraft command <span className="mono">ban {modal.player}{reason.trim() ? ` ${reason.trim()}` : ''}</span> on the running server.
          </p>
          <Field label="Reason (optional)">
            <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={100} placeholder="For example: griefing" />
          </Field>
        </Modal>
      ) : null}

      {modal?.kind === 'kick' ? (
        <Modal
          title={modal.title}
          onClose={() => setModal(null)}
          footer={
            <>
              <Btn onClick={() => setModal(null)}>Cancel</Btn>
              <Btn variant="primary" disabled={busy !== null} onClick={() => void runCommand('kick', modal.player, { reason: reason.trim() || undefined })}>
                Kick player
              </Btn>
            </>
          }
        >
          <p style={{ marginTop: 0 }}>
            This runs the Minecraft command <span className="mono">kick {modal.player}{reason.trim() ? ` ${reason.trim()}` : ''}</span> on the running server.
          </p>
          <Field label="Reason (optional)">
            <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={100} placeholder="For example: afk" />
          </Field>
        </Modal>
      ) : null}

      {modal?.kind === 'teleport' ? (
        <Modal
          title={modal.title}
          onClose={() => setModal(null)}
          footer={
            <>
              <Btn onClick={() => setModal(null)}>Cancel</Btn>
              <Btn variant="primary" disabled={busy !== null || destination.trim() === ''} onClick={() => void run('teleport', modal.player, { destination: destination.trim() })}>
                Teleport
              </Btn>
            </>
          }
        >
          <p style={{ marginTop: 0 }}>
            Enter a destination player name (for example <span className="mono">Alex</span>) or coordinates <span className="mono">x y z</span> (for example <span className="mono">100 64 -200</span>).
          </p>
          <Field label="Destination">
            <input className="input" value={destination} onChange={(e) => setDestination(e.target.value)} placeholder="Alex or 100 64 -200" maxLength={60} />
          </Field>
        </Modal>
      ) : null}

      {modal?.kind === 'give' ? (
        <Modal
          title={modal.title}
          onClose={() => setModal(null)}
          footer={
            <>
              <Btn onClick={() => setModal(null)}>Cancel</Btn>
              <Btn
                variant="primary"
                disabled={busy !== null || giveItem.trim() === '' || (giveTarget.trim() || modal.player).trim() === ''}
                onClick={() => void runCommand('give', giveTarget.trim() || modal.player, { item: giveItem.trim(), count: Number(giveCount.trim() || '1') })}
              >
                Give item
              </Btn>
            </>
          }
        >
          <p style={{ marginTop: 0 }}>
            This runs the Minecraft command <span className="mono">give {giveTarget.trim() || modal.player} {giveItem.trim().toLowerCase() || 'item'} {giveCount.trim() || '1'}</span> on the running server.
          </p>
          <Field label="Item id">
            <input className="input" value={giveItem} onChange={(e) => setGiveItem(e.target.value)} maxLength={100} placeholder="minecraft:diamond" spellCheck={false} />
          </Field>
          <Field label="Count">
            <input className="input" style={{ maxWidth: 120 }} value={giveCount} onChange={(e) => setGiveCount(e.target.value.replace(/[^0-9]/g, '').slice(0, 4))} placeholder="1" />
          </Field>
          <Field label="Player name (optional target)" hint="Change this to give the item to another player.">
            <input className="input" value={giveTarget} onChange={(e) => setGiveTarget(e.target.value)} maxLength={16} placeholder={modal.player} spellCheck={false} />
          </Field>
        </Modal>
      ) : null}

      {modal?.kind === 'inventory' ? (
        <Modal
          title={modal.title}
          onClose={() => setModal(null)}
          width={760}
          footer={<Btn onClick={() => setModal(null)}>Close</Btn>}
        >
          {busy?.startsWith('inventory:') ? (
            <Spinner label="Reading player data file..." />
          ) : inventory == null ? (
            <p className="small muted">No inventory data yet.</p>
          ) : (
            <>
              {inventory.running ? (
                <Notice level="warn">
                  <span className="small">The server is running. Stop the server first, then you can change the inventory. Reading is safe.</span>
                </Notice>
              ) : (
                <Notice level="info">
                  <span className="small">The server is stopped. Each save copies the player file to a backup folder first and writes the new file in one step.</span>
                </Notice>
              )}
              {inventoryMessage ? (
                <Notice level="ok">
                  <span className="small">{inventoryMessage}</span>
                </Notice>
              ) : null}
              <p className="small faint" style={{ marginTop: 0 }}>
                File: <span className="mono">{inventory.filePath}</span>
              </p>
              {inventory.slots.length === 0 ? (
                <p className="small muted">This player has no items in the inventory.</p>
              ) : (
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Slot</th>
                        <th>Item id</th>
                        <th>Count</th>
                        <th>Custom name</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {inventory.slots.map((slot) => (
                        <SlotRow
                          key={`${slot.index}-${slot.id}-${slot.count}`}
                          slot={slot}
                          disabled={inventory.running}
                          busy={busy !== null}
                          onSave={(index, itemId, count) =>
                            void editInventory(modal.player, { index, ...(itemId ? { itemId } : {}), ...(count ? { count: Number(count) } : {}) })
                          }
                          onClear={(index) => void editInventory(modal.player, { index, clear: true })}
                        />
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </Modal>
      ) : null}

      {modal?.kind === 'delete' ? (
        <Modal
          title={modal.title}
          onClose={() => setModal(null)}
          footer={
            <>
              <Btn onClick={() => setModal(null)}>Cancel</Btn>
              <Btn variant="danger" disabled={busy !== null} onClick={() => void deletePlayerData(modal.player)}>
                Delete player data
              </Btn>
            </>
          }
        >
          <Notice level="warn">
            <strong>This cannot be undone.</strong>
          </Notice>
          <p>
            This deletes the player data, stats and advancements of <strong>{modal.player}</strong> from the world folder. A backup copy is saved first, and the backup folder is shown after the delete.
          </p>
          {anyRunning ? (
            <Notice level="warn">
              <span className="small">The server is running. Stop the server first. The delete will be refused while the server runs.</span>
            </Notice>
          ) : null}
        </Modal>
      ) : null}
    </>
  );
}
