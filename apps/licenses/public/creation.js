// Licence progress (/create/track/<ref>): asks every 10 seconds whether the request moved on (approved, signed)
// and reloads the page when it did. Stops after 30 minutes; the page says how to check by hand.
(function () {
  var box = document.getElementById('track');
  if (!box || !window.fetch) return;
  var url = box.getAttribute('data-poll');
  var was = box.getAttribute('data-status');
  var tries = 0;
  function check() {
    if (++tries > 180) return;
    fetch(url, { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) { if (j && j.status && j.status !== was) location.reload(); else setTimeout(check, 10000); })
      .catch(function () { setTimeout(check, 30000); });
  }
  setTimeout(check, 10000);
})();
