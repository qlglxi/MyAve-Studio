-- ============================================================================
-- MyAve Studio · 主库 schema（myave.db）
-- 定稿：P1-T01 ｜ 2026-10-09 ｜ 唯一真相源：本文件
-- 改结构一律先改这里，再跑 db/migrate.py 升级；禁止直接手改库结构。
-- ----------------------------------------------------------------------------
-- 六张业务表：episodes / lines / characters / sessions / messages / settings
-- 一张全文索引虚表：lines_fts（FTS5；trigram 优先，环境不支持时 migrate.py 降级 unicode61）
-- 一张版本表：schema_version（系统表，不算业务表）
--
-- 两处上游文档口径不一致时的取舍（P1-T01 定稿，理由写在这里免得以后又吵）：
--   1. lines.importance：prd §7.2 写 DEFAULT 0，作业文档写「1~5，默认 1」
--      → 取 1~5、默认 1；"还没分析"用 analysis IS NULL 表示，不再拿 0 当占位。
--   2. episodes：prd 有 series/episode_no，作业文档有 number/air_date
--      → 取 series + episode_no（两季集号重号，必须能区分），补 air_date，不建 number。
--   3. characters：prd 是聊天型字段（persona/greeting/example_dialogue/temperature/
--      is_default/is_enabled），作业文档是资料型字段（name_en/band/color/avatar_path）
--      → 两侧都留；另加 slug（= mygo-avemujica-site 的角色 id，如 tomori），
--        整数主键仍是 id，但导入脚本靠 slug 做幂等键。
--   4. lines：prd 要 episode_id/character_id/importance/analysis，
--      mygo 有 mid_ms/duration_ms/alt/style/kind/shot → 全部保留；
--      mygo 那个 TEXT 主键 id（如 E03-00012345-007）落到 ext_id（UNIQUE），重跑迁移靠它对账。
--
-- 约定：时间统一毫秒整数（*_ms）；落库时间用 TEXT 的 datetime('now')；
--       可枚举值只存短代码；密钥不进 settings（走 P1-T06 的加密文件）。
-- 注意：外键要每个连接自己 PRAGMA foreign_keys=ON（migrate.py / search.py 已开）。
-- 注意：库文件路径由 MYAVE_DB 环境变量决定，开发期默认落仓库 db\myave.db，
--       打包后的正式版才落 %LOCALAPPDATA%\MyAveStudio\myave.db。
-- 注意：日志模式保持默认 DELETE —— 这块移动盘是 exFAT，WAL 要共享内存映射，别在盘上开 WAL。
-- ============================================================================

PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------------------
-- 1. episodes 集数表（两季各 13 集）
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS episodes (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,   -- 集数唯一编号
    series      TEXT    NOT NULL                     -- 季：mygo | avemujica
                        CHECK (series IN ('mygo', 'avemujica')),
    episode_no  INTEGER NOT NULL                     -- 集序号 1..13（两季各自从 1 数）
                        CHECK (episode_no BETWEEN 1 AND 13),
    title       TEXT,                                -- 集标题，暂空（P3-T06 剧情浏览再补）
    air_date    TEXT,                                -- 播出日期 YYYY-MM-DD，可空
    created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    UNIQUE (series, episode_no)                      -- 同季同集只能一条（P1-T04 要求）
);

-- ---------------------------------------------------------------------------
-- 2. characters 角色表（10 名默认角色 + 之后自建角色）
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS characters (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,  -- 角色唯一编号
    slug             TEXT    NOT NULL UNIQUE,            -- 与资料站一致的英文 id：tomori/anon/...
    name             TEXT    NOT NULL UNIQUE,            -- 中文名，如「高松灯」
    name_en          TEXT,                               -- 罗马音，如 Tomori Takamatsu
    band             TEXT                                -- 所属乐队
                     CHECK (band IS NULL OR band IN ('mygo', 'avemujica')),
    color            TEXT,                               -- 角色主题色 #RRGGBB，界面用
    avatar           TEXT,                               -- 头像文件相对路径；留空 = 待主人出图
    persona          TEXT    NOT NULL,                   -- 人设卡（AI 聊天的系统提示词素材）
    greeting         TEXT,                               -- 开场白（新会话的第一句）
    example_dialogue TEXT,                               -- 示例对白，存 JSON 数组文本，至少 2 组
    temperature      REAL    NOT NULL DEFAULT 0.8,       -- 采样温度
    is_default       INTEGER NOT NULL DEFAULT 0          -- 是否 10 名默认角色
                     CHECK (is_default IN (0, 1)),
    is_enabled       INTEGER NOT NULL DEFAULT 1          -- 是否上架可用
                     CHECK (is_enabled IN (0, 1)),
    created_at       TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at       TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- ---------------------------------------------------------------------------
-- 3. lines 台词表（核心表：台词剧情库 + 抽帧 + AI 分析都落这里）
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS lines (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,  -- 台词唯一编号
    ext_id        TEXT    UNIQUE,                     -- mygo 原 id（E03-00012345-007），幂等重导用；手写台词可空
    episode_id    INTEGER NOT NULL                    -- 所属集数
                  REFERENCES episodes(id) ON DELETE CASCADE,
    character_id  INTEGER                             -- 说话角色；未标注时为 NULL（不猜，P3-T04 才标）
                  REFERENCES characters(id) ON DELETE SET NULL,
    start_ms      INTEGER NOT NULL,                   -- 台词开始（毫秒）
    end_ms        INTEGER NOT NULL,                   -- 台词结束（毫秒）
    mid_ms        INTEGER,                            -- 中点（毫秒），抽帧定位用
    duration_ms   INTEGER,                            -- 时长（毫秒），= end_ms - start_ms
    text          TEXT    NOT NULL,                   -- 台词正文
    alt            TEXT,                              -- 配对到的另一语言轨文本
    speaker       TEXT,                               -- 字幕原始说话人；当前素材全空，留给 P3-T04
    style         TEXT,                               -- 字幕样式名（Default/CN/OP...），清洗留证用
    kind          TEXT    NOT NULL DEFAULT 'dialog',  -- dialog 对白 / inner 内心独白 / ...
    shot          TEXT,                               -- 中帧截图相对路径；空 = 还没抽帧
    importance    INTEGER NOT NULL DEFAULT 1          -- 重要度 1~5，AI 分析后回写
                  CHECK (importance BETWEEN 1 AND 5),
    analysis      TEXT,                               -- AI 剧情分析；NULL = 还没分析
    source        TEXT,                               -- 字幕/视频来源
    CHECK (end_ms >= start_ms)
);

-- ---------------------------------------------------------------------------
-- 4. sessions 会话表（一次与某角色的完整对话）
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sessions (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    character_id  INTEGER NOT NULL
                  REFERENCES characters(id) ON DELETE CASCADE,  -- 本会话跟谁聊
    title         TEXT    NOT NULL DEFAULT '新会话',             -- 会话标题，可改成首句摘要
    temperature   REAL    NOT NULL DEFAULT 0.7,                 -- 会话级采样温度
    created_at    TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at    TEXT    NOT NULL DEFAULT (datetime('now'))    -- 会话列表按这个排序
);

-- ---------------------------------------------------------------------------
-- 5. messages 消息表（会话里的每一条发言）
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS messages (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id  INTEGER NOT NULL
                REFERENCES sessions(id) ON DELETE CASCADE,      -- 属于哪个会话
    role        TEXT    NOT NULL
                CHECK (role IN ('user', 'assistant')),          -- 用户 / 角色
    content     TEXT    NOT NULL,                               -- 消息正文
    created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- ---------------------------------------------------------------------------
-- 6. settings 配置表（只管非敏感偏好；密钥绝不进这里，见 P1-T06）
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS settings (
    key         TEXT PRIMARY KEY,                               -- 配置键，如 theme_mode
    value       TEXT,                                           -- 统一存文本，用时再转型
    updated_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- ---------------------------------------------------------------------------
-- 索引（前三条是 P1-T01 硬要求，第四条是聊天列表 join 必需）
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_lines_episode_start ON lines(episode_id, start_ms);
CREATE INDEX IF NOT EXISTS idx_lines_character     ON lines(character_id);
CREATE INDEX IF NOT EXISTS idx_messages_session    ON messages(session_id);
CREATE INDEX IF NOT EXISTS idx_sessions_character  ON sessions(character_id, updated_at);

-- ---------------------------------------------------------------------------
-- 全文索引 lines_fts（FTS5，内容外挂在 lines 上，靠触发器同步）
-- tokenize：trigram 支持中文子串匹配，但只认 ≥3 字符查询 → 不支持的环境由
--           migrate.py 把下面这行替换成 unicode61；2 字以下查询由 db/search.py 降级 LIKE。
-- ---------------------------------------------------------------------------
CREATE VIRTUAL TABLE IF NOT EXISTS lines_fts USING fts5(
    text,
    alt,
    content='lines',
    content_rowid='id',
    tokenize='trigram'
);

-- 增删改自动同步 FTS（内容外挂模式必须自己写触发器）
CREATE TRIGGER IF NOT EXISTS lines_fts_ai AFTER INSERT ON lines BEGIN
    INSERT INTO lines_fts(rowid, text, alt) VALUES (new.id, new.text, new.alt);
END;

CREATE TRIGGER IF NOT EXISTS lines_fts_ad AFTER DELETE ON lines BEGIN
    INSERT INTO lines_fts(lines_fts, rowid, text, alt) VALUES ('delete', old.id, old.text, old.alt);
END;

CREATE TRIGGER IF NOT EXISTS lines_fts_au AFTER UPDATE ON lines BEGIN
    INSERT INTO lines_fts(lines_fts, rowid, text, alt) VALUES ('delete', old.id, old.text, old.alt);
    INSERT INTO lines_fts(rowid, text, alt) VALUES (new.id, new.text, new.alt);
END;

-- ---------------------------------------------------------------------------
-- 系统表 schema_version（migrate.py 用它判断该不该升级；不是业务表）
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS schema_version (
    version     INTEGER PRIMARY KEY,                            -- 已应用的 schema 版本号
    applied_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    note        TEXT                                            -- 这一版干了什么
);
