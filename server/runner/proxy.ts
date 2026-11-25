import http from 'node:http';
import net from 'node:net';
import type { Socket } from 'node:net';
export async function createProxy(upstreamPort: number, port = 0) {
    const sockets = new Set<Socket>();
    const server = http.createServer((req, res) => {
        const upstream = http.request({
            host: '127.0.0.1',
            port: upstreamPort,
            path: req.url,
            method: req.method,
            headers: { ...req.headers, host: `127.0.0.1:${upstreamPort}` }
        }, r => {
            const headers = { ...r.headers };
            delete headers['x-frame-options'];
            if (headers['content-security-policy'])
                headers['content-security-policy'] = String(headers['content-security-policy']).split(';').filter(s => !/^\s*frame-ancestors\b/i.test(s)).join(';');
            headers['x-branch-lens-proxy'] = '1';
            res.writeHead(r.statusCode || 502, headers);
            r.pipe(res);
        });
        upstream.on('error', () => {
            if (!res.headersSent)
                res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
            res.end('预览服务暂不可用');
        });
        req.pipe(upstream);
    });
    server.on('connection', s => {
        sockets.add(s);
        s.on('close', () => sockets.delete(s));
    });
    server.on('upgrade', (req, socket, head) => {
        const upstream = net.connect(upstreamPort, '127.0.0.1', () => {
            upstream.write(`${req.method} ${req.url} HTTP/${req.httpVersion}\r\n${req.rawHeaders.reduce((s, v, i, a) => i % 2 ? s : s + `${v}: ${v.toLowerCase() === 'host' ? `127.0.0.1:${upstreamPort}` : a[i + 1]}\r\n`, '')}\r\n`);
            if (head.length)
                upstream.write(head);
            socket.pipe(upstream).pipe(socket);
        });
        upstream.on('error', () => socket.destroy());
        socket.on('error', () => upstream.destroy());
    });
    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => resolve());
    });
    return { port: (server.address() as net.AddressInfo).port, close: async () => {
            sockets.forEach(s => s.destroy());
            await new Promise<void>(r => server.close(() => r()));
        } };
}
