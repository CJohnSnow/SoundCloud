// AppKit owns the write end of this pipe. macOS closes it even after a forced quit.
process.stdin.resume()
process.stdin.on('end', () => process.exit(0))
await import('./server/index.mjs')
