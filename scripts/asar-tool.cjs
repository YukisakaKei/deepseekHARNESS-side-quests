// Minimal asar reader: list, extract, or print a line range. No dependencies.
// Usage:
//   node scripts/asar-tool.cjs list  <asar> [filter] [outfile]
//   node scripts/asar-tool.cjs get   <asar> <innerPath> <outfile>
//   node scripts/asar-tool.cjs lines <asar> <innerPath> [from] [count]
const fs = require('fs');

function readHeader(asarPath) {
  const fd = fs.openSync(asarPath, 'r');
  const probe = Buffer.alloc(32);
  fs.readSync(fd, probe, 0, 32, 0);
  let jsonOffset, jsonSize, dataBase;
  if (probe.readUInt32LE(0) === 4) {
    // double-pickle format: [4][pickleB total][pickleB payload][jsonLen][json]
    jsonSize = probe.readUInt32LE(12);
    jsonOffset = 16;
    dataBase = 8 + 4 + probe.readUInt32LE(8);
  } else {
    jsonSize = probe.readUInt32LE(4);
    jsonOffset = 8;
    dataBase = 8 + jsonSize + ((4 - (jsonSize % 4)) % 4);
  }
  const jsonBuf = Buffer.alloc(jsonSize);
  fs.readSync(fd, jsonBuf, 0, jsonSize, jsonOffset);
  return { fd, header: JSON.parse(jsonBuf.toString('utf8')), dataBase };
}

function listAll(node, prefix, out) {
  if (!node || !node.files) return;
  for (const name of Object.keys(node.files)) {
    const child = node.files[name];
    const p = prefix ? prefix + '/' + name : name;
    if (child.files) listAll(child, p, out);
    else out.push(p + '\t' + (child.size || 0) + '\t' + (child.offset || '0') + (child.unpacked ? '\tUNPACKED' : ''));
  }
}

function findNode(header, innerPath) {
  const parts = innerPath.split('/').filter(Boolean);
  let node = header;
  for (const part of parts) {
    if (!node.files || !node.files[part]) return null;
    node = node.files[part];
  }
  return node;
}

function readNode(fd, dataBase, node) {
  const buf = Buffer.alloc(node.size);
  fs.readSync(fd, buf, 0, node.size, dataBase + parseInt(node.offset, 10));
  fs.closeSync(fd);
  return buf;
}

const [, , cmd, asarPath, a, b, c] = process.argv;

if (cmd === 'list') {
  const { fd, header } = readHeader(asarPath);
  const all = [];
  listAll(header, '', all);
  fs.closeSync(fd);
  const filter = (a || '').toLowerCase();
  const matched = filter ? all.filter((line) => line.toLowerCase().includes(filter)) : all;
  if (b) {
    fs.writeFileSync(b, matched.join('\n'), 'utf8');
    console.log('total=' + all.length + ' matched=' + matched.length + ' -> ' + b);
  } else {
    console.log(matched.join('\n'));
  }
} else if (cmd === 'get' || cmd === 'lines') {
  const { fd, header, dataBase } = readHeader(asarPath);
  const node = findNode(header, a);
  if (!node || node.files) { console.error('not a file: ' + a); process.exit(1); }
  if (node.unpacked) { console.error('file is unpacked: ' + a); process.exit(2); }
  const buf = readNode(fd, dataBase, node);
  if (cmd === 'get') {
    fs.writeFileSync(b, buf);
    console.log('extracted ' + node.size + ' bytes -> ' + b);
  } else {
    const from = parseInt(b, 10) || 1;
    const count = parseInt(c, 10) || 200;
    const lines = buf.toString('utf8').split(/\r?\n/);
    lines.slice(from - 1, from - 1 + count).forEach((line, index) => {
      console.log(String(from + index).padStart(7) + ': ' + line);
    });
  }
} else {
  console.error('usage: node scripts/asar-tool.cjs <list|get|lines> <asar> ...');
  process.exit(1);
}
