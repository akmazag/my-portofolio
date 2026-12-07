/**
 * Auth.gs — authentication, sessions and user management.
 *
 * Two methods, both resulting in an opaque server-side session token:
 *  1. Google identity (preferred): Session.getActiveUser() — available for
 *     Google Workspace users of the same domain as the deployer, or always
 *     when the web app is deployed "Execute as: User accessing".
 *  2. Email + password: salted, peppered, iterated HMAC-SHA256 hash.
 *     Plaintext passwords are never stored or logged.
 *
 * Sessions live in CacheService (key = SHA-256 of token, so a cache dump
 * does not reveal usable tokens) with sliding idle timeout + absolute expiry.
 */
var Auth = (function () {
  function cache_() { return CacheService.getScriptCache(); }

  function pepper_() {
    var p = PropertiesService.getScriptProperties();
    var v = p.getProperty(PROP.PEPPER);
    if (!v) { v = Utils.randomToken(); p.setProperty(PROP.PEPPER, v); }
    return v;
  }

  function hashPassword(password, salt) {
    var key = pepper_() + ':' + salt;
    var h = Utils.hmac(password, key);
    for (var i = 1; i < APP.PASSWORD_ITERATIONS; i++) h = Utils.hmac(h + password, key);
    return h;
  }

  function validatePasswordPolicy(pw) {
    pw = String(pw || '');
    if (pw.length < 10) throw new Error('Password minimal 10 karakter.');
    if (!/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw)) throw new Error('Password harus mengandung huruf dan angka.');
    if (pw.length > 128) throw new Error('Password terlalu panjang.');
  }

  function usersIndex_() {
    return CacheManager.remember('users-index', ['USERS'], 300, function () {
      var map = {};
      DB.table('USERS').all().forEach(function (u) {
        map[String(u.email || '').toLowerCase()] = u.userId;
      });
      return map;
    });
  }

  function findByEmail(email) {
    var id = usersIndex_()[String(email || '').toLowerCase().trim()];
    return id ? DB.table('USERS').get(id) : null;
  }

  function publicUser(u) {
    if (!u) return null;
    return {
      userId: u.userId, email: u.email, name: u.name, role: u.role, areas: u.areas || [],
      outlets: u.outlets || [], authMethod: u.authMethod, mustChangePassword: !!u.mustChangePassword,
      notifyEmail: !!u.notifyEmail, notifyTelegram: !!u.notifyTelegram, telegramChatId: u.telegramChatId || '',
      whatsappNumber: u.whatsappNumber || '', lastLoginAt: u.lastLoginAt, recordStatus: u.recordStatus,
      notifLastReadAt: u.notifLastReadAt
    };
  }

  function throttleKey_(email) { return 'lf:' + Utils.sha256(String(email).toLowerCase()).substring(0, 32); }

  function assertNotLocked_(email) {
    var n = Number(cache_().get(throttleKey_(email)) || 0);
    if (n >= APP.LOGIN_MAX_ATTEMPTS) {
      throw new Error('Terlalu banyak percobaan login. Akun dikunci sementara selama 15 menit.');
    }
  }

  function recordFailure_(email) {
    var k = throttleKey_(email);
    var n = Number(cache_().get(k) || 0) + 1;
    cache_().put(k, String(n), APP.LOGIN_LOCK_SEC);
  }

  function issueSession_(user, method) {
    var token = Utils.randomToken();
    var now = Date.now();
    var sess = { userId: user.userId, method: method, iat: now, abs: now + APP.SESSION_ABSOLUTE_SEC * 1000 };
    cache_().put('sess:' + Utils.sha256(token), JSON.stringify(sess), APP.SESSION_TTL_SEC);
    DB.table('USERS').update(user.userId, { lastLoginAt: Utils.nowIso() }, user.email);
    DB.table('USERS').commit();
    AuditService.log(publicUser(user), 'auth.login', 'USERS', user.userId, { method: method }, 'SUCCESS');
    return token;
  }

  function login(email, password) {
    email = String(email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Format email tidak valid.');
    assertNotLocked_(email);
    var user = findByEmail(email);
    var ok = false;
    if (user && user.recordStatus === 'ACTIVE' && user.passwordHash && user.authMethod !== 'GOOGLE') {
      ok = Utils.safeEqual(hashPassword(String(password || ''), user.passwordSalt), user.passwordHash);
    } else {
      hashPassword(String(password || ''), 'dummy-salt'); // equalise timing for unknown users
    }
    if (!ok) {
      recordFailure_(email);
      AuditService.log({ userId: user ? user.userId : '', email: email }, 'auth.login', 'USERS', user ? user.userId : '', { method: 'PASSWORD' }, 'FAILED');
      AuditService.flush();
      throw new Error('Email atau password salah.');
    }
    cache_().remove(throttleKey_(email));
    var token = issueSession_(user, 'PASSWORD');
    return { token: token, user: publicUser(user) };
  }

  function googleEmail() {
    try { return String(Session.getActiveUser().getEmail() || '').toLowerCase(); } catch (e) { return ''; }
  }

  function loginWithGoogle() {
    var email = googleEmail();
    if (!email) throw new Error('Identitas Google tidak tersedia untuk deployment ini. Gunakan login email & password.');
    var user = findByEmail(email);
    if (!user || user.recordStatus !== 'ACTIVE') throw new Error('Akun Google ' + email + ' belum terdaftar. Hubungi Super Admin.');
    if (user.authMethod === 'PASSWORD') throw new Error('Akun ini hanya diizinkan login dengan password.');
    var token = issueSession_(user, 'GOOGLE');
    return { token: token, user: publicUser(user) };
  }

  /** Resolve a token into the current user. Throws UNAUTHENTICATED. */
  function session(token) {
    var err = new Error('Sesi berakhir. Silakan login kembali.');
    err.code = 'UNAUTHENTICATED';
    if (!token || typeof token !== 'string' || token.length < 32 || token.length > 128) throw err;
    var key = 'sess:' + Utils.sha256(token);
    var raw = cache_().get(key);
    if (!raw) throw err;
    var sess = Utils.safeJson(raw, null);
    if (!sess || Date.now() > sess.abs) { cache_().remove(key); throw err; }
    var user = DB.table('USERS').get(sess.userId);
    if (!user || user.recordStatus !== 'ACTIVE') { cache_().remove(key); throw err; }
    cache_().put(key, raw, APP.SESSION_TTL_SEC); // sliding renewal
    var pu = publicUser(user);
    pu.sessionMethod = sess.method;
    return pu;
  }

  function logout(token) {
    if (token) cache_().remove('sess:' + Utils.sha256(String(token)));
    return true;
  }

  function changePassword(user, current, next) {
    var rec = DB.table('USERS').get(user.userId);
    if (rec.passwordHash && !Utils.safeEqual(hashPassword(String(current || ''), rec.passwordSalt), rec.passwordHash)) {
      throw new Error('Password saat ini salah.');
    }
    validatePasswordPolicy(next);
    var salt = Utils.randomToken().substring(0, 32);
    DB.table('USERS').update(user.userId, {
      passwordHash: hashPassword(next, salt), passwordSalt: salt, mustChangePassword: false,
      authMethod: rec.authMethod === 'GOOGLE' ? 'BOTH' : (rec.authMethod || 'PASSWORD')
    }, user.email);
    DB.table('USERS').commit();
    return true;
  }

  // ---------------------------------------------------------------- user management (Super Admin)
  function normalizeUserInput_(d) {
    var role = String(d.role || '').toUpperCase();
    if (!ROLES[role]) throw new Error('Role tidak valid.');
    var email = String(d.email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Email tidak valid.');
    var method = String(d.authMethod || 'BOTH').toUpperCase();
    if (['GOOGLE', 'PASSWORD', 'BOTH'].indexOf(method) < 0) method = 'BOTH';
    var areas = Utils.toList(d.areas).map(function (s) { return Utils.sanitize(s, 80); });
    var outlets = Utils.toList(d.outlets).map(function (s) { return Utils.sanitize(s, 40); });
    if (role === ROLES.AREA && !areas.length) throw new Error('User role AREA wajib memiliki minimal satu area.');
    if (role === ROLES.OUTLET && !outlets.length) throw new Error('User role OUTLET wajib memiliki minimal satu outlet.');
    return {
      email: email, name: Utils.sanitize(d.name, 120) || email, role: role, areas: areas, outlets: outlets,
      authMethod: method, notifyEmail: d.notifyEmail !== false, notifyTelegram: !!d.notifyTelegram,
      telegramChatId: Utils.sanitize(d.telegramChatId, 40), whatsappNumber: Utils.sanitize(d.whatsappNumber, 20)
    };
  }

  function listUsers() {
    return DB.table('USERS').all().map(publicUser);
  }

  /** Returns {user, tempPassword} — the temporary password is shown ONCE to the Super Admin. */
  function createUser(data, actor) {
    var u = normalizeUserInput_(data);
    if (findByEmail(u.email)) throw new Error('Email sudah terdaftar.');
    var temp = null;
    if (u.authMethod !== 'GOOGLE') {
      temp = generateTempPassword_();
      u.passwordSalt = Utils.randomToken().substring(0, 32);
      u.passwordHash = hashPassword(temp, u.passwordSalt);
      u.mustChangePassword = true;
    }
    var rec = DB.table('USERS').insert(u, actor.email);
    DB.table('USERS').commit();
    return { user: publicUser(rec), tempPassword: temp };
  }

  function updateUser(userId, data, actor) {
    var rec = DB.table('USERS').get(userId);
    if (!rec) throw new Error('User tidak ditemukan.');
    var u = normalizeUserInput_(Object.assign({}, publicUser(rec), data));
    if (u.email !== rec.email && findByEmail(u.email)) throw new Error('Email sudah dipakai user lain.');
    if (rec.userId === actor.userId && u.role !== ROLES.SUPER_ADMIN) throw new Error('Anda tidak dapat menurunkan role akun sendiri.');
    if (data.recordStatus && ['ACTIVE', 'INACTIVE'].indexOf(data.recordStatus) >= 0) {
      if (rec.userId === actor.userId && data.recordStatus !== 'ACTIVE') throw new Error('Anda tidak dapat menonaktifkan akun sendiri.');
      u.recordStatus = data.recordStatus;
    }
    var res = DB.table('USERS').update(userId, u, actor.email);
    DB.table('USERS').commit();
    return publicUser(res.record);
  }

  function resetPassword(userId, actor) {
    var rec = DB.table('USERS').get(userId);
    if (!rec) throw new Error('User tidak ditemukan.');
    var temp = generateTempPassword_();
    var salt = Utils.randomToken().substring(0, 32);
    DB.table('USERS').update(userId, {
      passwordSalt: salt, passwordHash: hashPassword(temp, salt), mustChangePassword: true,
      authMethod: rec.authMethod === 'GOOGLE' ? 'BOTH' : rec.authMethod
    }, actor.email);
    DB.table('USERS').commit();
    return { tempPassword: temp };
  }

  function updateProfile(user, data) {
    var patch = {
      name: Utils.sanitize(data.name, 120) || user.name,
      notifyEmail: !!data.notifyEmail,
      notifyTelegram: !!data.notifyTelegram,
      telegramChatId: Utils.sanitize(data.telegramChatId, 40),
      whatsappNumber: Utils.sanitize(data.whatsappNumber, 20)
    };
    var res = DB.table('USERS').update(user.userId, patch, user.email);
    DB.table('USERS').commit();
    return publicUser(res.record);
  }

  function generateTempPassword_() {
    var chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
    var hex = Utils.randomToken();
    var out = '';
    for (var i = 0; i < 12; i++) out += chars.charAt(parseInt(hex.substr(i * 2, 2), 16) % chars.length);
    return out + Math.floor(10 + (parseInt(hex.substr(30, 2), 16) % 89));
  }

  /** Used by setupDatabase(): makes sure at least one Super Admin exists. */
  function ensureSuperAdmin(email) {
    var t = DB.table('USERS');
    var has = t.all().some(function (u) { return u.role === ROLES.SUPER_ADMIN && u.recordStatus === 'ACTIVE'; });
    if (has) return null;
    email = String(email || '').toLowerCase();
    if (!email) throw new Error('Email Super Admin tidak diketahui. Jalankan createSuperAdmin("email@domain").');
    var temp = generateTempPassword_();
    var salt = Utils.randomToken().substring(0, 32);
    t.insert({
      email: email, name: 'Super Admin', role: ROLES.SUPER_ADMIN, areas: [], outlets: [], authMethod: 'BOTH',
      passwordSalt: salt, passwordHash: hashPassword(temp, salt), mustChangePassword: true, notifyEmail: true
    }, 'setup');
    t.commit();
    return { email: email, tempPassword: temp };
  }

  return {
    login: login, loginWithGoogle: loginWithGoogle, googleEmail: googleEmail, session: session, logout: logout,
    changePassword: changePassword, hashPassword: hashPassword, validatePasswordPolicy: validatePasswordPolicy,
    findByEmail: findByEmail, publicUser: publicUser, listUsers: listUsers, createUser: createUser,
    updateUser: updateUser, resetPassword: resetPassword, updateProfile: updateProfile, ensureSuperAdmin: ensureSuperAdmin
  };
})();
