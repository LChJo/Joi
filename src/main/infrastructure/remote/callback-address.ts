import { BlockList, isIP } from "node:net";
import { DomainError } from "../../domain/errors.js";

const reserved = new BlockList();
for (const network of [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.88.99.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/4",
  "240.0.0.0/4",
  "2001::/23",
  "2001:db8::/32",
  "2002::/16",
  "3fff::/20",
]) {
  const [ip, bits] = network.split("/");
  if (ip) reserved.addSubnet(ip, Number(bits), ip.includes(":") ? "ipv6" : "ipv4");
}
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
export function publicHost(ip: string) {
  if (isIP(ip) === 4) return !reserved.check(ip, "ipv4");
  return isIP(ip) === 6 && globalV6.check(ip, "ipv6") && !reserved.check(ip, "ipv6");
}
export function callbackAddress(input: string) {
  const invalid = () => new DomainError("letter_hook_invalid", "Choose a public HTTPS callback address.");
  if (!URL.canParse(input)) throw invalid();
  const url = new URL(input);
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$|\.$/gu, "");
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.hash ||
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    (isIP(hostname) !== 0 && !publicHost(hostname))
  )
    throw invalid();
  return url.href;
}
