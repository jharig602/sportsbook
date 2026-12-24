"use client";

import { useEffect } from "react";

export function ServiceWorker() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    // updateViaCache: "none" per the Next.js PWA guide — without it the browser may
    // serve sw.js from its HTTP cache and keep running a stale worker indefinitely,
    // which means a fixed notification bug never actually reaches the device.
    navigator.serviceWorker
      .register("/sw.js", { scope: "/", updateViaCache: "none" })
      .catch(() => {
        // Registration fails on unsupported browsers and in some private modes. The app
        // works fine without it; only push and offline caching are lost.
      });

    // Tell the server about this phone again, once a day. If the server has lost it, this
    // phone still believes it is signed up, shows as signed up, and gets nothing.
    const today = new Date().toDateString();
    const KEY = "push_saved_on";
    navigator.serviceWorker.ready
      .then((registration) => registration.pushManager?.getSubscription())
      .then(async (subscription) => {
        if (!subscription || localStorage.getItem(KEY) === today) return;
        const response = await fetch("/api/push/subscribe", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(subscription),
        });
        if (response.ok) localStorage.setItem(KEY, today);
      })
      .catch(() => {
        // Tried again the next time the app opens.
      });
  }, []);

  return null;
}
