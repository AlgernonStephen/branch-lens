import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TestContext } from 'node:test';

interface UpstreamRequest {
    url: string;
    headers: IncomingHttpHeaders;
    body: Record<string, any>;
}

export async function llmUpstream(t: TestContext, reply: (req: UpstreamRequest) => Response) {
    const requests: UpstreamRequest[] = [];
    const server = createServer(async (req, res) => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk);
        const captured = { url: req.url!, headers: req.headers, body: JSON.parse(Buffer.concat(chunks).toString()) };
        requests.push(captured);
        const response = reply(captured);
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(await response.text());
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise<void>(resolve => {
        server.close(() => resolve());
        server.closeAllConnections();
    }));
    return { baseUrl: 'http://127.0.0.1:' + (server.address() as AddressInfo).port, requests };
}
