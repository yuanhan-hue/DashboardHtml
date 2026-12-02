'use strict';
// 模拟项目：零依赖 Node HTTP 服务，用于验证一键导入与启动
const http = require('http');
const port = Number(process.env.PORT || 5173);

http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end('<!doctype html><html><head><meta charset="utf-8"><title>Demo Node App</title></head>' +
    '<body><h1>DEMO_NODE_OK</h1><p>port ' + port + '</p></body></html>');
}).listen(port, '127.0.0.1', () => {
  console.log('demo-node-app listening on ' + port);
});
