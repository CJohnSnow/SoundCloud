import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);
let settings;
let refreshAfter = 0;

export function isArchiveURL(input) {
  const url = URL.parse(input);
  return Boolean(
    url &&
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      /^(?:archive\.org|(?:ia|dn)\d+(?:\.[a-z]{2})?\.archive\.org)$/.test(
        url.hostname,
      ),
  );
}

async function proxyFor(hostname) {
  if (process.platform !== "darwin") return null;
  if (Date.now() >= refreshAfter) {
    refreshAfter = Date.now() + 30_000;
    settings = exec("/usr/sbin/scutil", ["--proxy"], { timeout: 2000 })
      .then(({ stdout }) => stdout)
      .catch(() => "");
  }
  const config = await settings;
  const exceptions =
    config.match(/ExceptionsList\s*:\s*<array>\s*\{([^}]*)\}/)?.[1] || "";
  const patterns = [...exceptions.matchAll(/^\s*\d+\s*:\s*(.+)$/gm)].flatMap(
    (match) => match[1].trim().split(/[;,\s]+/),
  );
  const bypassed = patterns.some((rule) => {
    if (rule === "*") return true;
    if (rule.startsWith("*.") || rule.startsWith(".")) {
      const suffix = rule.replace(/^\*?\./, "");
      return hostname === suffix || hostname.endsWith("." + suffix);
    }
    return hostname === rule;
  });
  if (bypassed) return null;
  const dict = new Map(
    [...config.matchAll(/^\s*(\w+)\s*:\s*([^\n]*)$/gm)].map((m) => [
      m[1],
      m[2].trim(),
    ]),
  );
  for (const [type, scheme] of [
    ["HTTPS", "http"],
    ["SOCKS", "socks5h"],
  ]) {
    if (dict.get(type + "Enable") !== "1") continue;
    const host = dict.get(type + "Proxy") || "";
    const port = Number(dict.get(type + "Port"));
    if (
      /^(?:[a-z\d.-]+|\[?[a-f\d:]+\]?)$/i.test(host) &&
      Number.isInteger(port) &&
      port > 0 &&
      port <= 65535
    ) {
      const address =
        host.includes(":") && !host.startsWith("[") ? "[" + host + "]" : host;
      return scheme + "://" + address + ":" + port;
    }
  }
  return null;
}

async function viaProxy(url, proxy, { method, headers, signal }) {
  const args = [
    "--disable",
    "--silent",
    "--include",
    "--suppress-connect-headers",
    "--globoff",
    "--proxy",
    proxy,
    "--noproxy",
    "",
    "--proto",
    "=https",
    "--connect-timeout",
    "12",
    "--max-time",
    "240",
  ];
  if (method === "HEAD") args.push("--head");
  for (const [name, value] of new Headers(headers))
    args.push("--header", name + ": " + value);
  args.push("--url", url.href);
  const child = spawn("/usr/bin/curl", args, {
    stdio: ["ignore", "pipe", "ignore"],
    signal,
  });
  let processError;
  child.on("error", (error) => {
    processError = error;
  });
  const exited = new Promise((resolve) => child.once("close", resolve));
  const chunks = child.stdout[Symbol.asyncIterator]();
  const stop = () => {
    child.kill();
    child.stdout.destroy();
  };
  const complete = async () => {
    const code = await exited;
    signal?.throwIfAborted();
    if (code !== 0 || processError)
      throw new Error("Internet Archive 网络连接中断，请稍后重试。");
  };
  try {
    let buffer = Buffer.alloc(0);
    let status, responseHeaders;
    while (!status) {
      const split = buffer.indexOf("\r\n\r\n");
      if (split === -1) {
        if (buffer.length > 65536)
          throw new Error("Internet Archive 响应头过大。");
        const part = await chunks.next();
        if (part.done) {
          await complete();
          throw new Error("Internet Archive 未返回响应头。");
        }
        buffer = Buffer.concat([buffer, part.value]);
        continue;
      }
      const [line, ...fields] = buffer
        .toString("latin1", 0, split)
        .split("\r\n");
      buffer = buffer.subarray(split + 4);
      const match = /^HTTP\/[\d.]+ (\d{3})\b/.exec(line);
      if (!match) throw new Error("无法读取 Internet Archive 响应。");
      if (Number(match[1]) < 200) continue;
      status = Number(match[1]);
      responseHeaders = new Headers();
      for (const field of fields) {
        const separator = field.indexOf(":");
        if (separator > 0)
          responseHeaders.append(
            field.slice(0, separator),
            field.slice(separator + 1).trim(),
          );
      }
    }
    if (method === "HEAD" || [204, 205, 304].includes(status)) {
      stop();
      return new Response(null, { status, headers: responseHeaders });
    }
    const body = new ReadableStream({
      start(controller) {
        if (buffer.length) controller.enqueue(buffer);
      },
      async pull(controller) {
        try {
          const part = await chunks.next();
          if (part.done) {
            await complete();
            controller.close();
          } else controller.enqueue(part.value);
        } catch (error) {
          stop();
          controller.error(error);
        }
      },
      cancel: stop,
    });
    return new Response(body, { status, headers: responseHeaders });
  } catch (error) {
    stop();
    signal?.throwIfAborted();
    throw error;
  }
}

export async function archiveFetch(
  input,
  { method = "GET", headers, signal, redirect = "follow" } = {},
) {
  if (!["GET", "HEAD"].includes(method))
    throw new Error("不支持此 Internet Archive 请求。");
  let url = new URL(input);
  for (let hop = 0; hop < 6; hop++) {
    if (!isArchiveURL(url))
      throw new Error("Internet Archive 返回了不支持的地址。");
    signal?.throwIfAborted();
    const proxy = await proxyFor(url.hostname);
    const response = proxy
      ? await viaProxy(url, proxy, { method, headers, signal })
      : await fetch(url, { method, headers, signal, redirect: "manual" });
    const next = response.headers.get("location");
    if (
      redirect === "manual" ||
      !next ||
      ![301, 302, 303, 307, 308].includes(response.status)
    )
      return response;
    await response.body?.cancel();
    if (redirect === "error")
      throw new Error("Internet Archive 请求发生跳转。");
    url = new URL(next, url);
  }
  throw new Error("Internet Archive 跳转次数过多。");
}
