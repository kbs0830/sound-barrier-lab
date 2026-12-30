// `pnpm build:wasm`：編譯 sbl-wasm，放到 public/sbl.wasm。
// 產物要提交進版本庫（跑前端不需要 Rust）；改了 crates/core 或 crates/wasm 之後重跑。
// 需要排隊或包一層指令時，用環境變數 CARGO_CMD 指定（以空白分隔），預設是 cargo。
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const capture = (cmd, args) => execFileSync(cmd, args, { cwd: root, encoding: "utf8" }).trim();

const sysroot = capture("rustc", ["--print", "sysroot"]);
const cargoHome = process.env.CARGO_HOME ?? join(homedir(), ".cargo");
const rustupHome = process.env.RUSTUP_HOME ?? join(homedir(), ".rustup");
// 後面的規則優先，所以由大範圍排到小範圍
const remap = [
  [homedir(), "home"],
  [cargoHome, "cargo"],
  [rustupHome, "rustup"],
  [sysroot, "rust"],
  [root, "sbl"],
].map(([from, to]) => `--remap-path-prefix=${from}=${to}`);

const [command, ...prefix] = (process.env.CARGO_CMD ?? "cargo").split(" ");
execFileSync(
  command,
  [
    ...prefix,
    "build",
    "--locked",
    "-p",
    "sbl-wasm",
    "--target",
    "wasm32-unknown-unknown",
    "--profile",
    "wasm-release",
  ],
  { cwd: root, stdio: "inherit", env: { ...process.env, CARGO_ENCODED_RUSTFLAGS: remap.join("\x1f") } },
);

const metadata = JSON.parse(capture("cargo", ["metadata", "--no-deps", "--format-version", "1"]));
const built = join(metadata.target_directory, "wasm32-unknown-unknown", "wasm-release", "sbl_wasm.wasm");

// 公開版本庫：產物裡不可以有本機路徑或使用者資料夾名稱
const user = basename(homedir());
const forbidden = [homedir(), cargoHome, rustupHome, sysroot, root, `Users/${user}`, `home/${user}/`]
  .flatMap((value) => [value.replaceAll("\\", "/"), value.replaceAll("/", "\\")])
  .map((value) => value.toLowerCase());
const wasm = readFileSync(built);
// 兩種解讀都查：UTF-8（路徑含中文）與逐位元組
const texts = [wasm.toString("utf8").toLowerCase(), wasm.toString("latin1").toLowerCase()];
if (forbidden.some((value) => texts.some((text) => text.includes(value)))) {
  throw new Error("sbl.wasm 含有本機路徑，停止");
}

mkdirSync(join(root, "public"), { recursive: true });
copyFileSync(built, join(root, "public", "sbl.wasm"));
console.log(`完成：public/sbl.wasm ${wasm.length} bytes`);
