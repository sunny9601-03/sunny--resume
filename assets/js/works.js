import { bindEntryDetails, escapeHtml as esc, hasAttachments, usableUrl, watchMedia } from "./portfolio-details.js";

// 徽章可增减，unit 留空即可隐藏单位。icon 可使用你自己的相对路径。
const BADGES = [
  { icon: "legend", value: "1000", unit: "万+", name: "数字人 B 端商业交付", description: "主导数字员工平台及通信、金融、医疗等行业头部大客项目交付上线" },
  { icon: "epic", value: "258", unit: "所+", name: "AI 心小屋校园落地", description: "统筹静音舱、精灵米洛与家校后台全链路生态，已落地 258 余所学校" },
  { icon: "rare", value: "+32.5", unit: "%", name: "拟真人 AI 直播转化", description: "从 0 到 1 打造拟真人直播平台 1.0，较虚拟人直播转化率提升 32.5%" },
  { icon: "growth", value: "200", unit: "余家", name: "千坐席级智能客服", description: "服务千坐席级头部客户，高频操作压缩至 3–5 秒，累计交付 200 余家" },
  { icon: "milestone", value: "2.46", unit: "万人", name: "AI 情感陪伴覆盖", description: "通过多智能体对话与游戏化成长体系引导青少年主动表达，累计覆盖使用约 2.46 万人" },
];

// 分类可增减。作品的 category 应匹配分类 id。
const CATEGORIES = [
  { id: "ai-companion", name: "AI 情感陪伴与软硬件", en: "AI COMPANION & HARDWARE" },
  { id: "digital-human", name: "数字人与多模态平台", en: "DIGITAL HUMAN & AIGC" },
  { id: "smart-service", name: "智能客服与知识库", en: "SMART CUSTOMER SERVICE" },
];

// 可增减作品。image、video、poster、document、outcome 和 url 都可以留空。
const WORKS = [
  {
    category: "ai-companion",
    title: "AI 心小屋 · 情感陪伴空间",
    description: "2024/12–至今｜面向 K12 青少年的 AI 原生情感陪伴软硬件产品。深入校园场景挖掘“被动治疗→主动表达”的用户痛点与教育端管理需求，基于大模型搭建多智能体（Agent）协作框架，融合多模态情绪识别、任务式心理干预与个性化对话引导；统筹硬件（沉浸式静音舱）、交互（精灵米洛）与家校管理后台/心理档案库全链路生态，打造“监测-研判-干预-预警”闭环，并联合知名心理研究机构与高校完成 1TB+ 心理情感数据集建设，持续迭代 Agent 架构与游戏化成长体系。",
    tags: ["AI Agent", "软硬件结合", "多模态情感"],
    image: "assets/img/works/ai-heart-cabin.jpg",
    video: "",
    poster: "",
    document: "",
    outcome: "落地 258 余所学校，覆盖使用约 2.46 万人，共建 1TB+ 心理情感数据集",
    url: "https://miloaihome.com",
  },
  {
    category: "digital-human",
    title: "数字员工与 AIGC 平台",
    description: "2024/5–2025/8｜面向企业降本与 AIGC 营销需求，以 2D/3D 数字人和大模型为基座，实现“配置-生成-多场景投放”闭环。从 0 到 1 设计多端（大屏/App/H5）数字人交互产品、AIGC 一键生成短视频平台（3 分钟配置即可产出宣传片，覆盖宣传/内训/客服场景）及 2D/3D 视频内容生产平台；搭建综合运营管理平台，管控全产品线资源分配并接入第三方服务；作为产品负责人全流程统筹通信、金融、医疗等行业头部 B 端大客从招投标到交付推广。",
    tags: ["2D/3D 数字人", "AIGC 视频", "toB 交付"],
    image: "assets/img/works/digital-employee-platform.png",
    video: "",
    poster: "assets/img/works/digital-employee-thumb.png",
    coverPosition: "center 20%",
    document: "",
    outcome: "累计项目金额 1000 万+，视频交付效率提升 40%，交付人效提升 30%+",
    url: "",
  },
  {
    category: "digital-human",
    title: "AI 数字人直播平台",
    description: "2021/6–2022/11｜结合对话机器人与数字人技术，面向主流电商直播平台有效利用商家闲时流量、提升转化。重构开播流程，实现商品一键上传同步、智能写稿迭代与可视化直播间操作台；针对多家知名家电及快消品牌运营痛点，推出商品利益点自动抓取曝光策略；从 0 到 1 搭建 3D 虚拟人资产与内部建模评审体系，设计 2D 拟真人直播平台 1.0（真人形象+AI 语音）及现场录制验收标准，实现产品自研并结束外部技术依赖。",
    tags: ["AI 直播", "拟真人 1.0", "数字人资产"],
    image: "assets/img/works/ai-live-stream.png",
    coverPosition: "center 35%",
    video: "",
    poster: "",
    document: "",
    outcome: "拟真人转化率提升 32.5%，配置效率 +30%+，AI 语音使用率 95%+，GMV 转化率相对 +5.8%",
    url: "https://weixin.qq.com/sph/A6jgyA4hcy",
  },
  {
    category: "smart-service",
    title: "新零售智能客服平台",
    description: "2019/6–2021/11｜为企业商家提供覆盖 AI 机器人、全渠道咨询中台与知识交付的一体化智能客服解决方案。负责“坐席辅助 + 知识库”双核心模块规划与迭代，拆解商详信息截取与高频知识查询等痛点并重构检索与话术推荐路径；组建 6 人知识交付团队，输出标准化工作流并设计知识训练工具（语料清洗、问答预归类、数据导出）；独立组织 50 余场产品培训会及头部大客线下训练营。",
    tags: ["智能客服", "坐席辅助", "知识库"],
    image: "assets/img/works/smart-customer-service.png",
    coverPosition: "top center",
    video: "",
    poster: "",
    document: "",
    outcome: "服务千坐席级头部客户，高频操作缩至 3–5 秒，累计交付 40 余家，知识库交付效率 +20%+",
    url: "",
  },
];

const badgeWall = document.querySelector("[data-badge-wall]");
badgeWall.insertAdjacentHTML("afterbegin", BADGES.map(({ icon, value, unit, name, description }) => {
  const src = usableUrl(icon?.includes(".") ? icon : `assets/img/badges/${icon || "legend"}.png`);
  return `<article class="bw-badge">
    ${src ? `<img class="bw-emblem" src="${esc(src)}" alt="">` : ""}
    <p class="bw-value">${esc(value === "" || value == null ? "—" : value)}${unit ? `<small>${esc(unit)}</small>` : ""}</p>
    <p class="bw-label">${esc(name || "填写你的成就名称")}</p>
    <p class="bw-note">${esc(description || "填写你的成果或成就描述")}</p>
  </article>`;
}).join(""));

const nav = document.querySelector("[data-works-nav]");
const root = document.querySelector("[data-works-sections]");
const categoryNames = Object.fromEntries(CATEGORIES.map((c) => [c.id, c.name]));
const activeCategories = CATEGORIES.map((category) => ({
  category,
  count: WORKS.filter((work) => work.category === category.id).length,
})).filter(({ count }) => count > 0);

let activeCategory = "all";
nav.hidden = !WORKS.length;
nav.innerHTML = [
  `<button type="button" class="works-nav-item is-active" data-filter="all" aria-pressed="true">全部作品<b>${WORKS.length}</b></button>`,
  ...activeCategories.map(({ category, count }) => (
    `<button type="button" class="works-nav-item" data-filter="${esc(category.id)}" aria-pressed="false">${esc(category.name)}<b>${count}</b></button>`
  )),
].join("");

function renderWork(work, index) {
  const thumbnail = usableUrl(work.poster) || usableUrl(work.image);
  const link = usableUrl(work.url);
  const canView = hasAttachments(work) || (!work.placeholder && (work.description || work.outcome));
  const mediaLabel = usableUrl(work.video) ? "视频" : usableUrl(work.document) ? "文档" : usableUrl(work.url) ? "点击下方链接观看演示" : "项目配图待补充";
  const categoryLabel = categoryNames[work.category] || "";
  return `<article class="card work reveal is-in">
    <div class="work-cover${thumbnail ? "" : " is-missing"}">
      ${thumbnail ? `<img src="${esc(thumbnail)}" alt="${esc(work.title)}" loading="lazy"${work.coverPosition ? ` style="object-position:${esc(work.coverPosition)}"` : ""}>` : `<span>${mediaLabel}</span>`}
      ${categoryLabel ? `<span class="work-cat-badge">${esc(categoryLabel)}</span>` : ""}
    </div>
    <div class="work-body">
      <h4 class="work-title">${esc(work.title || "填写你的作品名称")}</h4>
      <div class="work-tags">${(work.tags || []).map((tag) => `<span class="chip chip-mint">${esc(tag)}</span>`).join("")}</div>
      <p class="work-description">${esc(work.description || "")}</p>
      <p class="work-outcome">${esc(work.outcome || (work.placeholder ? "可选添加作品成果" : ""))}</p>
      ${canView || link ? `<div class="entry-actions">
        ${canView ? `<button class="entry-action" type="button" data-entry-details="${index}">查看作品</button>` : ""}
        ${link ? `<a class="entry-action" href="${esc(link)}" target="_blank" rel="noopener">作品链接 ↗</a>` : ""}
      </div>` : ""}
    </div>
  </article>`;
}

function renderList(filter) {
  const items = WORKS.map((work, sourceIndex) => ({ work, sourceIndex }))
    .filter(({ work }) => filter === "all" || work.category === filter);
  root.innerHTML = `<div class="works-grid works-grid-two">${items.map(({ work, sourceIndex }) => renderWork(work, sourceIndex)).join("")}</div>`;
}

watchMedia(root);
renderList(activeCategory);
bindEntryDetails(root, WORKS);

nav.addEventListener("click", (event) => {
  const btn = event.target.closest("[data-filter]");
  if (!btn || btn.dataset.filter === activeCategory) return;
  activeCategory = btn.dataset.filter;
  nav.querySelectorAll("[data-filter]").forEach((el) => {
    const isActive = el.dataset.filter === activeCategory;
    el.classList.toggle("is-active", isActive);
    el.setAttribute("aria-pressed", String(isActive));
  });
  renderList(activeCategory);
});
