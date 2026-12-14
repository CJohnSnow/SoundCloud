// The desktop launcher owns the write end of this pipe. Exit when it closes.
process.stdin.resume()
process.stdin.on('end', () => process.exit(0))
await import('./server/index.mjs')
