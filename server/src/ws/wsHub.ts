import type http from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type { MatchService } from '../services/matchService.js';
import type { MatchEvent, PubSubBus } from '../services/pubsub.js';
import type { BallRecord } from '../types/index.js';

interface ManagedSocket {
  ws: WebSocket;
  matchId: string;
  replaying: boolean;
  lastSentSeq: number;
  liveBuffer: BallRecord[];
}

/**
 * WebSocket Hub for `/ws?matchId=<id>&since=<seq>`.
 *
 * Guarantees zero missed balls & zero duplicates on reconnect:
 *   1. Immediately starts buffering incoming live events for this socket.
 *   2. Fetches every ball with `seq > since` in ASC order from PostgreSQL.
 *   3. Sends replayed balls first, then flushes buffered live balls where `seq > lastSentSeq`.
 *   4. Switches to direct live streaming.
 */
export class WsHub {
  private readonly wss: WebSocketServer;
  private readonly clients = new Set<ManagedSocket>();
  private readonly unsubscribe: () => void;

  constructor(
    server: http.Server | null,
    private readonly matchService: MatchService,
    pubsub: PubSubBus
  ) {
    this.wss = server
      ? new WebSocketServer({ server, path: '/ws' })
      : new WebSocketServer({ noServer: true });
    this.unsubscribe = pubsub.subscribe((event) => this.handleEvent(event));

    this.wss.on('connection', (ws, req) => {
      void this.handleConnection(ws, req.url ?? '/ws');
    });
  }

  handleUpgrade(req: http.IncomingMessage, socket: import('node:stream').Duplex, head: Buffer): void {
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.wss.emit('connection', ws, req);
    });
  }

  private safeSend(ws: WebSocket, payload: unknown): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  private async handleConnection(ws: WebSocket, rawUrl: string): Promise<void> {
    const url = new URL(rawUrl, 'http://localhost');
    const matchId = (url.searchParams.get('matchId') ?? 'demo').trim();
    const sinceParam = url.searchParams.get('since');
    const parsedSince = sinceParam !== null ? Number(sinceParam) : 0;
    const sinceSeq = Number.isFinite(parsedSince) && parsedSince >= 0 ? Math.trunc(parsedSince) : 0;

    const client: ManagedSocket = {
      ws,
      matchId,
      replaying: true,
      lastSentSeq: sinceSeq,
      liveBuffer: [],
    };
    this.clients.add(client);

    ws.on('close', () => {
      this.clients.delete(client);
    });
    ws.on('error', () => {
      this.clients.delete(client);
    });

    try {
      // Step 1: Query PostgreSQL for all balls after `sinceSeq` in strict order
      const missed = await this.matchService.getBallsSince(matchId, sinceSeq);

      // Step 2: Stream missed balls in order
      for (const ball of missed) {
        if (ball.seq > client.lastSentSeq) {
          this.safeSend(ws, { type: 'ball', replayed: true, ...ball });
          client.lastSentSeq = ball.seq;
        }
      }

      // Step 3: Flush any live balls that arrived during replay (deduped by seq)
      client.liveBuffer.sort((a, b) => a.seq - b.seq);
      for (const ball of client.liveBuffer) {
        if (ball.seq > client.lastSentSeq) {
          this.safeSend(ws, { type: 'ball', replayed: false, ...ball });
          client.lastSentSeq = ball.seq;
        }
      }
      client.liveBuffer = [];
      client.replaying = false;

      // Step 4: Let client know replay finished so UI can close "While you were away" marker
      this.safeSend(ws, {
        type: 'replay_complete',
        matchId,
        replayedCount: missed.length,
        lastSeq: client.lastSentSeq,
      });
    } catch (err) {
      console.error('[ws] replay error:', err);
      client.replaying = false;
      this.safeSend(ws, { type: 'error', message: 'Failed to replay missed balls.' });
    }
  }

  private handleEvent(event: MatchEvent): void {
    for (const client of this.clients) {
      if (client.matchId !== event.matchId) continue;

      if (event.type === 'ball') {
        if (client.replaying) {
          client.liveBuffer.push(event.ball);
        } else if (event.ball.seq > client.lastSentSeq) {
          this.safeSend(client.ws, { type: 'ball', replayed: false, ...event.ball });
          client.lastSentSeq = event.ball.seq;
        }
      } else {
        this.safeSend(client.ws, event);
      }
    }
  }

  getClientCount(matchId?: string): number {
    if (!matchId) return this.clients.size;
    let count = 0;
    for (const c of this.clients) {
      if (c.matchId === matchId) count++;
    }
    return count;
  }

  close(): Promise<void> {
    this.unsubscribe();
    for (const client of this.clients) {
      try {
        client.ws.terminate();
      } catch {
        // ignore
      }
    }
    this.clients.clear();
    return new Promise((resolve) => this.wss.close(() => resolve()));
  }
}
