const { expect } = require("@playwright/test");

const TEST_DB_URL = "https://lebarave-test-default-rtdb.invalid";

function makeConfig(overrides = {}) {
  return {
    firebaseDbUrl: TEST_DB_URL,
    theme: "ocean",
    vehicles: [{ name: "Test EV", batteryKwh: 60 }],
    users: [
      { pseudo: "Alice", password: "alice-pass" },
      { pseudo: "Bob", password: "bob-pass" }
    ],
    chargers: [
      { id: "Borne", name: "Borne principale", powerKw: 7.4, description: "Wallbox" },
      { id: "Mobile", name: "Chargeur mobile", powerKw: 3.7, description: "Prise" }
    ],
    slots: [{ id: "HC1", label: "Nuit", start: "22:00", end: "06:00" }],
    ...overrides
  };
}

async function setupApp(page, { config = makeConfig(), initialReservations = {} } = {}) {
  const backend = {
    reservations: structuredClone(initialReservations),
    statuses: { GET: 200, PUT: 200, DELETE: 200 },
    networkErrors: new Set(),
    invalidJson: false,
    requests: []
  };

  await page.route("**/AppChargeursVEConfig.json**", route =>
    route.fulfill({ json: config })
  );
  await page.route(`${TEST_DB_URL}/**`, async route => {
    const request = route.request();
    const method = request.method();
    backend.requests.push({ method, url: request.url() });

    if (backend.networkErrors.has(method)) {
      await route.abort("failed");
      return;
    }

    const status = backend.statuses[method] ?? 200;
    if (status >= 400) {
      await route.fulfill({ status, body: `Mock Firebase ${method} error` });
      return;
    }

    if (method === "GET") {
      if (backend.invalidJson) {
        await route.fulfill({ contentType: "application/json", body: "{" });
        return;
      }
      await route.fulfill({ json: backend.reservations });
      return;
    }

    const encodedKey = new URL(request.url()).pathname.split("/").pop().replace(/\.json$/, "");
    const key = decodeURIComponent(encodedKey);
    if (method === "PUT") {
      backend.reservations[key] = JSON.parse(request.postData());
    } else if (method === "DELETE") {
      delete backend.reservations[key];
    }
    await route.fulfill({ json: null });
  });

  await page.goto("/");
  return backend;
}

async function login(page, pseudo = "Alice", password = "alice-pass") {
  await page.locator("#userSelect").selectOption(pseudo);
  await page.locator("#passwordInput").fill(password);
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.locator("#appSection")).toBeVisible();
}

async function expectAgendaMatchesCenteredDay(page) {
  await expect.poll(() => page.evaluate(() => {
    const scroll = document.getElementById("agendaScroll");
    const scrollBounds = scroll.getBoundingClientRect();
    const center = scrollBounds.left + scrollBounds.width / 2;
    const days = [...document.querySelectorAll("#agendaGrid .day-col[data-date]")];
    const centered = days.reduce((nearest, day) => {
      const bounds = day.getBoundingClientRect();
      const distance = Math.abs(bounds.left + bounds.width / 2 - center);
      return !nearest || distance < nearest.distance ? { day, distance } : nearest;
    }, null)?.day;

    if (!centered) return false;
    const [year, month, day] = centered.dataset.date.split("-").map(Number);
    const expectedBanner = new Date(year, month - 1, day).toLocaleDateString("fr-FR", {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric"
    });
    return centered.classList.contains("is-selected")
      && document.getElementById("selectedDateBanner").textContent === expectedBanner
      && centered.querySelector(".day-sub").textContent === centered.dataset.date;
  })).toBe(true);
}

module.exports = {
  TEST_DB_URL,
  expectAgendaMatchesCenteredDay,
  login,
  makeConfig,
  setupApp
};
