/**
 * TriggerManager.gs — idempotent installation of time-driven triggers.
 * Every install first removes existing triggers for the same handler, so
 * triggers are never duplicated no matter how often setup is run.
 *
 * Handlers (global functions in Code.gs):
 *   scheduledSync      every N minutes (5/10/15/30) or every hour
 *   continueSync       one-off, resumes a checkpointed run
 *   manualSyncJob      one-off, "Sync Now" from the UI (returns instantly)
 *   dailyDigestJob     daily at DIGEST_HOUR (Asia/Jakarta)
 *   maintenanceJob     hourly: lifecycle, ending-soon alerts, retention, backup
 */
var TriggerManager = (function () {
  var ALLOWED_INTERVALS = [5, 10, 15, 30, 60];

  function byHandler_(name) {
    return ScriptApp.getProjectTriggers().filter(function (t) { return t.getHandlerFunction() === name; });
  }

  function remove_(name) {
    byHandler_(name).forEach(function (t) { ScriptApp.deleteTrigger(t); });
  }

  function installSync(minutes) {
    minutes = Number(minutes) || Settings.get('SYNC_INTERVAL_MINUTES') || 15;
    if (ALLOWED_INTERVALS.indexOf(minutes) < 0) throw new Error('Interval harus salah satu dari: ' + ALLOWED_INTERVALS.join(', ') + ' menit.');
    remove_('scheduledSync');
    var b = ScriptApp.newTrigger('scheduledSync').timeBased();
    if (minutes === 60) b.everyHours(1); else b.everyMinutes(minutes);
    b.create();
    return minutes;
  }

  function installDigest(hour) {
    hour = Utils.clamp(Number(hour === undefined ? Settings.get('DIGEST_HOUR') : hour), 0, 23);
    remove_('dailyDigestJob');
    ScriptApp.newTrigger('dailyDigestJob').timeBased().everyDays(1).atHour(hour).nearMinute(0).inTimezone(APP.TZ).create();
    return hour;
  }

  function installMaintenance() {
    remove_('maintenanceJob');
    ScriptApp.newTrigger('maintenanceJob').timeBased().everyHours(1).create();
  }

  var testLog = { continuations: 0, manual: 0 };

  function scheduleContinuation() {
    if (DB.env() === 'TEST') { testLog.continuations++; return true; } // never create real triggers from tests
    if (byHandler_('continueSync').length) return false;
    ScriptApp.newTrigger('continueSync').timeBased().after(60 * 1000).create();
    return true;
  }

  function clearContinuation() { if (DB.env() !== 'TEST') remove_('continueSync'); }

  /** Queue a manual sync to run in its own execution within ~1 minute. */
  function scheduleManualSync() {
    if (byHandler_('manualSyncJob').length) return { queued: false, reason: 'Sinkronisasi manual sudah dalam antrian.' };
    if (SyncEngine.running()) return { queued: false, reason: 'Sinkronisasi sedang berjalan.' };
    ScriptApp.newTrigger('manualSyncJob').timeBased().after(1000).create();
    return { queued: true };
  }

  function clearManual() { remove_('manualSyncJob'); }

  function installAll() {
    var res = { sync: null, digest: null, maintenance: true };
    if (Settings.get('SYNC_ENABLED')) res.sync = installSync(); else remove_('scheduledSync');
    if (Settings.get('DIGEST_ENABLED')) res.digest = installDigest(); else remove_('dailyDigestJob');
    installMaintenance();
    return res;
  }

  function removeAll() {
    ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
  }

  function status() {
    var all = ScriptApp.getProjectTriggers();
    var count = function (h) { return all.filter(function (t) { return t.getHandlerFunction() === h; }).length; };
    return {
      sync: count('scheduledSync'), digest: count('dailyDigestJob'), maintenance: count('maintenanceJob'),
      continuation: count('continueSync'), manual: count('manualSyncJob'), total: all.length,
      duplicates: ['scheduledSync', 'dailyDigestJob', 'maintenanceJob'].filter(function (h) { return count(h) > 1; })
    };
  }

  return { installSync: installSync, installDigest: installDigest, installMaintenance: installMaintenance,
    scheduleContinuation: scheduleContinuation, clearContinuation: clearContinuation, scheduleManualSync: scheduleManualSync,
    clearManual: clearManual, testLog: testLog, installAll: installAll, removeAll: removeAll, status: status, ALLOWED_INTERVALS: ALLOWED_INTERVALS };
})();
