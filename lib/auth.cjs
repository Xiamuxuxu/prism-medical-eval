// Local RBAC authentication with scrypt-hashed passwords and in-memory HTTP-only sessions.
const fs = require("node:fs");
const path = require("node:path");
const { randomBytes, scryptSync, timingSafeEqual } = require("node:crypto");

const USER_ROLES = ["admin", "研发工程师", "医疗质控人员", "医生", "药师", "护士"];
const PERMISSIONS = {
  "review:sign": new Set(["admin", "医疗质控人员", "医生", "药师", "护士"]),
  "project:write": new Set(["admin", "研发工程师", "医疗质控人员"]),
  "agent:configure": new Set(["admin", "研发工程师"]),
  "model:configure": new Set(["admin", "研发工程师", "医疗质控人员"]),
  "guardrail:write": new Set(["admin", "医疗质控人员", "研发工程师"]),
  "audit:read": new Set(["admin", "医疗质控人员", "医生", "药师", "护士", "研发工程师"]),
  "users:manage": new Set(["admin"]),
};

const COOKIE_NAME = "prism_session";
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const sessions = new Map(); // token -> { userId, username, displayName, role, expiresAt }

const usersFile = () => {
  const root = process.env.LENGJING_DATA || path.join(__dirname, "..", "data");
  return path.join(root, "auth-users.json");
};

const err = (message, status = 400) => Object.assign(Error(message), { status });

function loadUsers() {
  const file = usersFile();
  if (!fs.existsSync(file)) return [];
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function saveUsers(users) {
  const file = usersFile();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + "." + process.pid + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(users, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function hashPassword(password, salt = randomBytes(16).toString("hex")) {
  const hash = scryptSync(String(password), salt, 64).toString("hex");
  return { salt, hash };
}

function verifyPassword(password, salt, expectedHex) {
  const actual = scryptSync(String(password), salt, 64);
  const expected = Buffer.from(expectedHex, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function publicUser(u) {
  return { id: u.id, username: u.username, displayName: u.displayName, role: u.role, createdAt: u.createdAt };
}

function isEnabled() {
  return process.env.LENGJING_REQUIRE_AUTH === "1" || loadUsers().length > 0;
}

function parseCookies(header = "") {
  const out = {};
  for (const part of String(header || "").split(";")) {
    const i = part.indexOf("=");
    if (i < 1) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    out[k] = decodeURIComponent(v);
  }
  return out;
}

function tokenFromReq(req) {
  const authz = String(req?.headers?.authorization || "");
  if (authz.toLowerCase().startsWith("bearer ")) return authz.slice(7).trim();
  const cookies = parseCookies(req?.headers?.cookie);
  return cookies[COOKIE_NAME] || "";
}

function getSession(req) {
  const token = tokenFromReq(req);
  if (!token) return null;
  const s = sessions.get(token);
  if (!s) return null;
  if (Date.now() > s.expiresAt) {
    sessions.delete(token);
    return null;
  }
  return { ...s, token };
}

function hasPermission(user, perm) {
  if (!user) return false;
  const allowed = PERMISSIONS[perm];
  return allowed ? allowed.has(user.role) : false;
}

function requirePerm(req, perm) {
  if (!isEnabled()) return null; // Local demo mode until first admin is created.
  const session = getSession(req);
  if (!session) throw err("请先登录账号后再执行该操作", 401);
  if (perm && !hasPermission(session, perm)) throw err("当前角色（" + session.role + "）无权执行该操作", 403);
  return session;
}

function validateUsername(username) {
  const u = String(username || "").trim();
  if (!/^[a-zA-Z0-9._-]{3,32}$/.test(u)) throw err("用户名需为 3–32 位字母、数字、点、下划线或连字符");
  return u;
}

function validatePassword(password) {
  const p = String(password || "");
  if (p.length < 8 || p.length > 128) throw err("密码长度需为 8–128 个字符");
  return p;
}

function createUser({ username, displayName, role, password }, { allowFirstAdmin = false } = {}) {
  const users = loadUsers();
  const u = validateUsername(username);
  const p = validatePassword(password);
  const name = String(displayName || u).trim().slice(0, 48);
  if (!name) throw err("请填写显示姓名");
  if (!USER_ROLES.includes(role)) throw err("角色无效，可选：" + USER_ROLES.join(" / "));
  if (users.some((x) => x.username.toLowerCase() === u.toLowerCase())) throw err("用户名已存在", 409);
  if (allowFirstAdmin && users.length > 0) throw err("已完成初始化，请使用管理员账号登录后新增成员", 409);
  const { salt, hash } = hashPassword(p);
  const record = {
    id: "usr-" + randomBytes(6).toString("hex"),
    username: u,
    displayName: name,
    role,
    salt,
    hash,
    createdAt: new Date().toISOString(),
  };
  users.push(record);
  saveUsers(users);
  return publicUser(record);
}

function login(username, password) {
  const users = loadUsers();
  const u = String(username || "").trim().toLowerCase();
  const user = users.find((x) => x.username.toLowerCase() === u);
  if (!user || !verifyPassword(String(password || ""), user.salt, user.hash)) throw err("用户名或密码错误", 401);
  const token = randomBytes(24).toString("hex");
  const session = {
    userId: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    expiresAt: Date.now() + SESSION_TTL_MS,
  };
  sessions.set(token, session);
  return { token, user: publicUser(user) };
}

function logout(req) {
  const token = tokenFromReq(req);
  if (token) sessions.delete(token);
}

function sessionCookie(token) {
  return `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`;
}

function clearCookie() {
  return `${COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`;
}

function status(req) {
  const users = loadUsers();
  const session = getSession(req);
  return {
    initialized: users.length > 0,
    enabled: isEnabled(),
    userCount: users.length,
    roles: USER_ROLES,
    user: session ? { id: session.userId, username: session.username, displayName: session.displayName, role: session.role } : null,
  };
}

function clearSessions() {
  sessions.clear();
}

module.exports = {
  USER_ROLES,
  PERMISSIONS,
  COOKIE_NAME,
  usersFile,
  loadUsers,
  publicUser,
  isEnabled,
  getSession,
  hasPermission,
  requirePerm,
  createUser,
  login,
  logout,
  sessionCookie,
  clearCookie,
  status,
  clearSessions,
};
