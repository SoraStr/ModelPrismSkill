# ModelPrismSkill（棱镜 Agent Skill 版）

> 基于影色舞（HuePrint）色彩指纹法的**独立、零依赖全链路大模型真伪检测与深度取证 Agent Skill**。
>
> 配套 Web 端主项目：[SoraStr/ModelPrism](https://github.com/SoraStr/ModelPrism) · 论文预印本 DOI：[10.5281/zenodo.24340930](https://doi.org/10.5281/zenodo.24340930)

本仓库完全脱离主项目独立运行，内置 **205 个商用/开源模型双档参考指纹库**（含 194 个 Stealth 隐蔽探针基线、125 个 CoT 双档基线）与预构建单文件零依赖 Node.js CLI（`skills/modelprism/scripts/modelprism.mjs`），**安装即用，无需 `npm install`**。

兼容 Claude Code、Codex、Cursor、Antigravity、OpenClaw 等所有支持 Agent Skills 规范的编程助手。

---

## 一键安装

### 方式 1：通过 `skills` CLI 安装（推荐）

```bash
npx skills add SoraStr/ModelPrismSkill
```

### 方式 2：手动拷贝到本机通用 Skills 目录

```bash
git clone https://github.com/SoraStr/ModelPrismSkill.git
cp -R ModelPrismSkill/skills/modelprism ~/.agents/skills/modelprism
```

> 运行环境仅需 **Node.js ≥ 18**（零第三方运行时依赖）。

---

## 核心能力

- **全链路主动检测**：`/models` 模型发现、单模型检测（`quick` / `standard` / `deep` / `stealth`）、采样不足四计数 `insufficient_data` 门禁、参考侧共同达标题目门槛、与论文一致的独立 60 题 Stage-2 复核。
- **Claude 自动协议优选与 1-bit 密码学验签**：`--protocol auto` 检测 Claude 系模型时自动先试探 Anthropic Messages（`/v1/messages`），不通再无感回退 OpenAI Chat Completions；支持 1-bit 思考签名自验与双端官方签名互验。
- **双端 A/B 对比（同网关 vs 跨供应商 S2 校准）**：显式区分同一接入点前后复查与同一模型跨供应商对照（S2 混合距离校准，低预算自动提示初筛边界）。
- **整站批量审计 & 自动化深度取证**：一次检测多模型，自动执行 $C_k^2$ 两两查重矩阵、非官方控制标签泄露扫描、Token 算术与分词器比对、Base58 / UUIDv7 响应编号排雷、品牌色与高散度收缩防误判；可直接离线复盘 ModelPrism WebUI 导出的 `hueprint-site-audit-*.json`。
- **零 API Key「Subagent 独立自检」**：通过拉起严格 1:1 空白上下文的宿主机子代理，在无需提供 API Key 的前提下直接指纹检测当前宿主机正在使用的模型，并支持同宿主跨档位对比抵消系统提示词偏移。
- **论文原理内置 + 通俗白话汇报**：Skill 内置《影色舞》核心数学直觉（`RGB100` 空间、正则化能量、支持集逃逸、U 统计量、S1–S6 实证基准）与取证侦探手册，同时输出机器可读 JSON 与通俗易懂的 Markdown 报告。

---

## 仓库结构

```text
ModelPrismSkill/
├── LICENSE
├── README.md
└── skills/
    └── modelprism/
        ├── SKILL.md                    # Agent Skill 主入口与工作流规范
        ├── README.md                   # Skill 详细 CLI 用法
        ├── package.json                # 零运行时依赖（仅开发/测试依赖）
        ├── data/                       # 离线题库、阈值表、gzip 压缩 205 模型参考库
        ├── references/                 # 论文原理、深度取证手册、CLI 完整参数参考
        ├── scripts/
        │   ├── modelprism.mjs          # 预构建零依赖单文件可执行 CLI
        │   └── build.mjs               # esbuild 打包脚本
        ├── src/                        # 完整独立 TypeScript 源码
        └── tests/                      # 隔离性、核心算法、取证与零 node_modules 黑盒 E2E 测试
```

---

## CLI 快速示例

```bash
# 查看内置指纹库
node skills/modelprism/scripts/modelprism.mjs library list --query claude

# 单模型核验（Claude 自动优先 Anthropic Messages + 异常独立复核 + 1-bit 思考签名校验）
MODELPRISM_API_KEY="sk-..." node skills/modelprism/scripts/modelprism.mjs check \
  --base-url https://relay.example.com/v1 \
  --model claude-opus-5-5 \
  --preset quick --auto-stage2 --with-sig \
  --out check.json --report-md check-report.md

# 离线深度复盘 ModelPrism WebUI 导出的审计 JSON
node skills/modelprism/scripts/modelprism.mjs forensics \
  --input ./hueprint-site-audit.json \
  --report-md forensics-report.md

# 零 API Key Subagent 独立自检（生成盲测探针单 & 离线评分）
node skills/modelprism/scripts/modelprism.mjs plan \
  --preset stealth --claimed anthropic/claude-opus-5.5 --out plan.json
```

完整 11 个子命令文档请查看 [skills/modelprism/references/cli-reference.md](skills/modelprism/references/cli-reference.md)。

---

## 本地开发与验证

```bash
cd skills/modelprism
npm install
npm run verify   # typecheck + build scripts/modelprism.mjs + vitest 全部测试
```

---

## License

与主项目一致采用双协议（详见 [LICENSE](LICENSE)）：

- 源码与脚本（`src/`、`scripts/`、`tests/`）：**MIT License**
- 预构建参考指纹库（`data/`）与文档： **CC BY 4.0**
