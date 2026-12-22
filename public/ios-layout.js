// iOS Safari (26+) does not paint position:fixed content below the layout viewport, so a map sized
// to 100dvh leaves a black band behind the floating bottom toolbar. On iOS browsers this makes the
// page as tall as the screen (--ios-screen-height) so the map fills that band; app.css then lifts
// the bottom overlays by the covered height. Same method as expo/expo PR 52522.
// A classic, blocking script in <head> (it runs before early-map.js builds the map); a file, not
// inline, so the CSP needs no extra hash. Home Screen mode has no toolbar, so it keeps the plain layout.
(function () {
  try {
    if (!window.CSS || !CSS.supports("-webkit-touch-callout", "none")) return;
    if (navigator.standalone || (window.matchMedia && matchMedia("(display-mode: standalone)").matches)) return;
    var root = document.documentElement;
    root.classList.add("ios-webkit");
    // outerHeight alone can come back no taller than the page (seen on a real phone), which leaves the band
    // unpainted; the screen's own height (long side when upright) is the floor.
    var screenHeight = function () {
      var long = Math.max(screen.width, screen.height), short = Math.min(screen.width, screen.height);
      return window.innerHeight >= window.innerWidth ? long : short;
    };
    var setHeight = function () { root.style.setProperty("--ios-screen-height", Math.max(window.outerHeight, screenHeight()) + "px"); };
    setHeight();
    window.addEventListener("resize", setHeight);
    // The document must never scroll (overflow:hidden does not stop every case); keep keyboard and zoom working.
    window.addEventListener("scroll", function () {
      if (window.scrollY === 0 && window.scrollX === 0) return;
      if ((window.visualViewport && window.visualViewport.scale > 1) || /^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement || {}).tagName || "")) return;
      window.scrollTo(0, 0);
    });
  } catch (_) { /* the plain layout still works */ }
})();
