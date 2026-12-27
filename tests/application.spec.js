const { test, expect } = require("@playwright/test");
const {
  expectAgendaMatchesCenteredDay,
  login,
  makeConfig,
  setupApp
} = require("./helpers");

test.beforeEach(/**
 * Fixe la même date de référence pour rendre les tests indépendants de l'horloge réelle.
 * @param {import("@playwright/test").Page} page - Page Playwright du test.
 * @returns {Promise<void>} Résout après l'installation de l'horloge simulée.
 */ async ({ page }) => {
  await page.clock.install({ time: new Date("2026-12-29T12:00:00.000Z") });
});

test("validates the documented configuration constraints", /**
 * Vérifie que chaque contrainte de configuration produit une erreur utile.
 * @param {import("@playwright/test").Page} page - Page Playwright du test.
 * @returns {Promise<void>} Résout après les vérifications de configuration.
 */ async ({ page }) => {
  await setupApp(page);
  const valid = makeConfig();
  const cases = [
    { config: null, error: "racine du JSON" },
    { config: { ...valid, firebaseDbUrl: "" }, error: "firebaseDbUrl" },
    { config: { ...valid, users: [valid.users[0]] }, error: "users" },
    { config: { ...valid, users: [...valid.users, ...valid.users, ...valid.users, ...valid.users] }, error: "users" },
    { config: { ...valid, chargers: [valid.chargers[0]] }, error: "chargers" },
    { config: { ...valid, chargers: [{ ...valid.chargers[0], powerKw: 0 }, valid.chargers[1]] }, error: "powerKw" },
    { config: { ...valid, slots: [] }, error: "slots" },
    { config: { ...valid, slots: [...valid.slots, ...valid.slots, ...valid.slots] }, error: "slots" },
    { config: { ...valid, vehicles: [] }, error: "vehicles" },
    { config: { ...valid, vehicles: [{ name: "EV", batteryKwh: 0 }] }, error: "batteryKwh" }
  ];

  for (const { config, error } of cases) {
    const errors = await page.evaluate(
      /**
       * Valide la configuration transmise dans le contexte du navigateur.
       * @param {Object|null} input - Configuration soumise au validateur.
       * @returns {string[]} Erreurs de validation.
       */
      input => validateConfig(input),
      config
    );
    expect(errors.join(" ")).toContain(error);
  }
  expect(await page.evaluate(
    /**
     * Valide la configuration nominale dans le contexte du navigateur.
     * @param {Object} input - Configuration valide attendue.
     * @returns {string[]} Erreurs produites par le validateur.
     */
    input => validateConfig(input),
    valid
  )).toEqual([]);
});

test("falls back to the ocean theme for an unknown theme", /**
 * Vérifie qu'un thème inconnu applique la palette océan par défaut.
 * @param {import("@playwright/test").Page} page - Page Playwright du test.
 * @returns {Promise<void>} Résout après les assertions de thème.
 */ async ({ page }) => {
  await setupApp(page, { config: makeConfig({ theme: "unknown" }) });
  await login(page);
  await expect(page.locator("#appSection")).toBeVisible();
  expect(await page.locator("html").evaluate(
    /**
     * Lit la couleur principale appliquée sur la racine du document.
     * @param {HTMLElement} element - Racine HTML à inspecter.
     * @returns {string} Valeur calculée de la propriété CSS principale.
     */
    element => getComputedStyle(element).getPropertyValue("--primary").trim()
  ))
    .toBe("#0f766e");
});

test("accepts valid login, rejects invalid credentials, and persists only the pseudo", /**
 * Vérifie les identifiants invalides et valides et l'absence de mot de passe persistant.
 * @param {import("@playwright/test").Page} page - Page Playwright du test.
 * @returns {Promise<void>} Résout après les assertions de session.
 */ async ({ page }) => {
  await setupApp(page);
  await page.locator("#userSelect").selectOption("Alice");
  await page.locator("#passwordInput").fill("wrong");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.locator("#loginError")).toHaveText("Pseudo ou mot de passe incorrect.");
  await expect(page.locator("#loginSection")).toBeVisible();

  await page.locator("#passwordInput").fill("alice-pass");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.locator("#appSection")).toBeVisible();
  expect(await page.evaluate(/**
   * Lit le pseudo de session conservé dans le stockage local.
   * @returns {string|null} Pseudo mémorisé par l'application.
   */ () => localStorage.getItem("lebarave_session_user"))).toBe("Alice");
  expect(await page.evaluate(/**
   * Récupère les valeurs persistées pour vérifier qu'aucun mot de passe n'y figure.
   * @returns {string[]} Valeurs enregistrées dans le stockage local.
   */ () => Object.values(localStorage))).not.toContain("alice-pass");
});

test("restores a known session and returns to login on logout", /**
 * Vérifie la restauration d'un pseudo connu et son effacement à la déconnexion.
 * @param {import("@playwright/test").Page} page - Page Playwright du test.
 * @returns {Promise<void>} Résout après les assertions de connexion et déconnexion.
 */ async ({ page }) => {
  await page.addInitScript(/**
   * Prépare une session connue avant le chargement de l'application.
   * @returns {void} Enregistre le pseudo de session dans le navigateur.
   */ () => localStorage.setItem("lebarave_session_user", "Alice"));
  await setupApp(page);
  await expect(page.locator("#appSection")).toBeVisible();
  await page.locator("#btnLogout").click();
  await expect(page.locator("#loginSection")).toBeVisible();
  expect(await page.evaluate(/**
   * Lit le pseudo après la déconnexion pour confirmer l'effacement de session.
   * @returns {string|null} Valeur persistée après la déconnexion.
   */ () => localStorage.getItem("lebarave_session_user"))).toBeNull();
});

test("rejects an unknown saved pseudo and requires login", /**
 * Vérifie qu'un pseudo enregistré absent de la configuration ne restaure pas la session.
 * @param {import("@playwright/test").Page} page - Page Playwright du test.
 * @returns {Promise<void>} Résout après la vérification de l'écran de connexion.
 */ async ({ page }) => {
  await page.addInitScript(/**
   * Prépare un pseudo absent de la configuration avant le chargement.
   * @returns {void} Enregistre le pseudo inconnu dans le navigateur.
   */ () => localStorage.setItem("lebarave_session_user", "Unknown"));
  await setupApp(page);
  await expect(page.locator("#loginSection")).toBeVisible();
});

test("books a free charger, blocks another booking in the same slot, then cancels", /**
 * Vérifie la réservation, l'exclusion d'un second chargeur et l'annulation.
 * @param {import("@playwright/test").Page} page - Page Playwright du test.
 * @returns {Promise<void>} Résout après les assertions du cycle de réservation.
 */ async ({ page }) => {
  const backend = await setupApp(page);
  await login(page);
  await page.locator('#agendaGrid [data-date="2026-12-29"] [data-action="book"][data-charger="Borne"]').click();
  await expect(page.locator("#toast")).toContainText("Réservation enregistrée");
  const unavailableRow = page.locator('#agendaGrid [data-date="2026-12-29"] [data-action="book"][data-charger="Mobile"]').locator("xpath=..");
  await expect(unavailableRow.locator("[data-action='book']")).toBeDisabled();
  await expect(unavailableRow).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(unavailableRow).toHaveCSS("border-left-width", "4px");
  await expect(unavailableRow).toHaveCSS("border-top-width", "1px");
  const bookedRow = page.locator('#agendaGrid [data-date="2026-12-29"] [data-action="cancel"]').locator("xpath=..");
  await expect(bookedRow).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(page.locator('#agendaGrid [data-date="2026-12-29"] .booking-mine')).toHaveText("Réservé par vous");
  expect(Object.keys(backend.reservations)).toEqual(["20261229_HC1_Borne"]);

  await page.locator('#agendaGrid [data-date="2026-12-29"] [data-action="cancel"]').click();
  await expect(page.locator("#toast")).toContainText("Réservation annulée");
  expect(backend.reservations).toEqual({});
});

test("shows another user's booking without allowing cancellation", /**
 * Vérifie qu'une réservation d'autrui est visible mais non annulable par l'utilisateur courant.
 * @param {import("@playwright/test").Page} page - Page Playwright du test.
 * @returns {Promise<void>} Résout après les assertions d'autorisation d'annulation.
 */ async ({ page }) => {
  await setupApp(page, {
    initialReservations: {
      "20261229_HC1_Borne": {
        date: "2026-12-29", slotId: "HC1", chargerId: "Borne", user: "Bob"
      }
    }
  });
  await login(page);
  const bookingRow = page.locator('#agendaGrid [data-date="2026-12-29"] .charger-row').first();
  await expect(bookingRow.locator(".booking-other")).toHaveText("Réservé : Bob");
  await expect(bookingRow.locator('[data-action="cancel"]')).toHaveCount(0);
});

test("rechecks the latest server state before a competing reservation", /**
 * Vérifie que la dernière version serveur empêche une réservation concurrente du même créneau.
 * @param {import("@playwright/test").Page} page - Page Playwright du test.
 * @returns {Promise<void>} Résout après les assertions de concurrence.
 */ async ({ page }) => {
  const backend = await setupApp(page);
  await login(page);
  backend.reservations["20261229_HC1_Borne"] = {
    date: "2026-12-29", slotId: "HC1", chargerId: "Borne", user: "Alice"
  };
  await page.locator('#agendaGrid [data-date="2026-12-29"] [data-action="book"][data-charger="Mobile"]').click();
  await expect(page.locator("#toast")).toContainText("Vous avez déjà réservé un chargeur pour ce créneau");
  expect(Object.keys(backend.reservations)).toEqual(["20261229_HC1_Borne"]);
});

test("persists a reservation across reloads", /**
 * Vérifie qu'une réservation Firebase réapparaît après le rechargement de la page.
 * @param {import("@playwright/test").Page} page - Page Playwright du test.
 * @returns {Promise<void>} Résout après le rechargement et les assertions de persistance.
 */ async ({ page }) => {
  const backend = await setupApp(page);
  await login(page);
  await page.locator('#agendaGrid [data-date="2026-12-29"] [data-action="book"][data-charger="Borne"]').click();
  await expect(page.locator("#toast")).toContainText("Réservation enregistrée");
  await page.reload();
  await expect(page.locator("#appSection")).toBeVisible();
  await expect(page.locator('#agendaGrid [data-date="2026-12-29"] .booking-mine')).toHaveText("Réservé par vous");
  expect(Object.keys(backend.reservations)).toEqual(["20261229_HC1_Borne"]);
});

test("purges reservations older than the retention cutoff and keeps the cutoff date", /**
 * Vérifie que la purge retire les dates antérieures à la borne sans retirer cette borne.
 * @param {import("@playwright/test").Page} page - Page Playwright du test.
 * @returns {Promise<void>} Résout après les assertions des clés conservées et expirées.
 */ async ({ page }) => {
  await setupApp(page);
  const result = await page.evaluate(/**
   * Crée des réservations aux bornes de rétention et renvoie le résultat de la purge.
   * @returns {{cutoff: string, cleaned: string[], expiredKeys: string[]}} Dates et clés classées.
   */ () => {
    const cutoff = getCutoffIsoDate();
    const expired = addDays(cutoff, -1);
    const map = {
      expired: { date: expired },
      boundary: { date: cutoff },
      future: { date: addDays(cutoff, 1) },
      missingDate: { user: "Alice" },
      empty: null
    };
    const { cleaned, expiredKeys } = purgeExpiredEntries(map);
    return { cutoff, cleaned: Object.keys(cleaned), expiredKeys: expiredKeys.sort() };
  });
  expect(result.cleaned).toEqual(["boundary", "future"]);
  expect(result.expiredKeys).toEqual(["empty", "expired", "missingDate"]);
});

test("deletes expired Firebase entries during synchronization", /**
 * Vérifie que la synchronisation supprime du serveur les réservations expirées.
 * @param {import("@playwright/test").Page} page - Page Playwright du test.
 * @returns {Promise<void>} Résout après les assertions de synchronisation et de suppression.
 */ async ({ page }) => {
  const backend = await setupApp(page, {
    initialReservations: {
      "20250101_HC1_Borne": { date: "2025-01-01", slotId: "HC1", chargerId: "Borne", user: "Bob" },
      "20261229_HC1_Borne": { date: "2026-12-29", slotId: "HC1", chargerId: "Borne", user: "Bob" }
    }
  });
  await login(page);
  await expect.poll(/**
   * Relit les réservations simulées jusqu'à la fin de leur purge.
   * @returns {Object} Réservations restantes sur le backend simulé.
   */ () => backend.reservations).toEqual({
    "20261229_HC1_Borne": { date: "2026-12-29", slotId: "HC1", chargerId: "Borne", user: "Bob" }
  });
  expect(backend.requests.some(
    /**
     * Repère la requête DELETE envoyée lors de la purge.
     * @param {Object} request - Requête Firebase simulée.
     * @returns {boolean} True si la méthode de requête est DELETE.
     */
    request => request.method === "DELETE"
  )).toBe(true);
});

test("handles overnight slot durations and date arithmetic across month and year boundaries", /**
 * Vérifie les durées traversant minuit et les additions de dates aux limites calendaires.
 * @param {import("@playwright/test").Page} page - Page Playwright du test.
 * @returns {Promise<void>} Résout après les assertions de durée, énergie et dates.
 */ async ({ page }) => {
  await setupApp(page);
  const result = await page.evaluate(/**
   * Calcule les durées, dates et énergie dans le contexte de la page.
   * @returns {Object} Résultats des fonctions de date et de calcul d'énergie.
   */ () => ({
    overnightDuration: getSlotDurationHours({ start: "22:00", end: "06:00" }),
    exactMidnightDuration: getSlotDurationHours({ start: "00:00", end: "00:00" }),
    monthEnd: addDays("2026-12-31", 1),
    yearStart: addDays("2027-01-01", -1),
    maxEnergy: formatSlotMaxKwh({ powerKw: 7.4 }, { start: "22:00", end: "06:00" })
  }));
  expect(result).toEqual({
    overnightDuration: 8,
    exactMidnightDuration: 24,
    monthEnd: "2027-01-01",
    yearStart: "2026-12-31",
    maxEnergy: "(+59,2 kWh max.)"
  });
});

test("displays calendar slots in ascending start-time order", /**
 * Vérifie que l'ordre du calendrier dépend des heures de début, et non de la configuration.
 * @param {import("@playwright/test").Page} page - Page Playwright du test.
 * @returns {Promise<void>} Résout après la vérification de l'ordre des créneaux affichés.
 */ async ({ page }) => {
  const config = makeConfig({
    slots: [
      { id: "HC2", label: "Soir", start: "22:00", end: "06:00" },
      { id: "HC1", label: "Matin", start: "06:00", end: "14:00" }
    ]
  });
  await setupApp(page, { config });
  await login(page);

  const displayedStartTimes = await page.locator(
    '#agendaGrid .day-col.is-selected .slot-label > span:nth-child(2)'
  ).evaluateAll(
    /**
     * Extrait les heures de début des libellés de créneau.
     * @param {HTMLElement[]} elements - Libellés de créneau affichés.
     * @returns {string[]} Heures de début au format HH:mm.
     */
    elements => elements.map(
       /**
        * Extrait l'heure de début du libellé de chaque créneau.
        * @param {HTMLElement} element - Libellé de créneau affiché.
        * @returns {string} Heure de début au format HH:mm.
        */
      element => element.textContent.trim().slice(0, 5)
    )
  );
  expect(displayedStartTimes).toEqual(["06:00", "22:00"]);
});

test("does not allow booking a slot that has already ended", /**
 * Vérifie qu'un créneau nocturne terminé est affiché comme passé et n'est pas réservable.
 * @param {import("@playwright/test").Page} page - Page Playwright du test.
 * @returns {Promise<void>} Résout après la vérification de l'état du créneau.
 */ async ({ page }) => {
  const config = makeConfig({
    slots: [{ id: "HC1", label: "Nuit", start: "22:00", end: "06:00" }]
  });
  await setupApp(page, { config });
  await login(page);
  await expect(page.locator('#agendaGrid [data-date="2026-12-28"] .slot-past-tag').first()).toHaveText("Passé");
});

test("reports Firebase HTTP and network errors without treating them as successful sync", /**
 * Vérifie l'affichage des erreurs HTTP et réseau sans perdre les réservations côté serveur.
 * @param {import("@playwright/test").Page} page - Page Playwright du test.
 * @returns {Promise<void>} Résout après les scénarios d'échec et de reprise.
 */ async ({ page }) => {
  const backend = await setupApp(page);
  backend.statuses.GET = 503;
  await login(page);
  await expect(page.locator("#toast")).toContainText("Erreur synchro : Firebase GET 503");
  await expect(page.locator("#netDebugCard")).toBeVisible();

  backend.statuses.GET = 200;
  backend.statuses.PUT = 500;
  await page.locator('#agendaGrid [data-date="2026-12-29"] [data-action="book"][data-charger="Borne"]').click();
  await expect(page.locator("#toast")).toContainText("Erreur : Firebase PUT 500");
  expect(backend.reservations).toEqual({});

  backend.statuses.PUT = 200;
  await page.locator('#agendaGrid [data-date="2026-12-29"] [data-action="book"][data-charger="Borne"]').click();
  await expect(page.locator("#toast")).toContainText("Réservation enregistrée");
  backend.statuses.DELETE = 500;
  await page.locator('#agendaGrid [data-date="2026-12-29"] [data-action="cancel"]').click();
  await expect(page.locator("#toast")).toContainText("Erreur : Firebase DELETE 500");
  expect(Object.keys(backend.reservations)).toEqual(["20261229_HC1_Borne"]);

  backend.statuses.DELETE = 200;
  await page.locator('#agendaGrid [data-date="2026-12-29"] [data-action="cancel"]').click();
  await expect(page.locator("#toast")).toContainText("Réservation annulée");
  backend.networkErrors.add("GET");
  await page.locator("#btnToday").click();
  await page.locator('#agendaGrid [data-date="2026-12-29"] [data-action="book"][data-charger="Borne"]').click();
  await expect(page.locator("#toast")).toContainText("Erreur : Failed to fetch");
  expect(backend.reservations).toEqual({});
});

test("reports invalid Firebase JSON instead of treating it as an empty result", /**
 * Vérifie qu'une réponse JSON invalide est signalée au lieu d'être traitée comme vide.
 * @param {import("@playwright/test").Page} page - Page Playwright du test.
 * @returns {Promise<void>} Résout après la vérification de l'erreur de synchronisation.
 */ async ({ page }) => {
  const backend = await setupApp(page);
  backend.invalidJson = true;
  await login(page);
  await expect(page.locator("#toast")).toContainText("Erreur synchro");
  await expect(page.locator("#netDebugCard")).not.toBeVisible();
});

test("escapes untrusted config and reservation text instead of rendering markup", /**
 * Vérifie que les valeurs non fiables sont affichées comme texte et non interprétées comme HTML.
 * @param {import("@playwright/test").Page} page - Page Playwright du test.
 * @returns {Promise<void>} Résout après les assertions anti-injection HTML.
 */ async ({ page }) => {
  const malicious = '<img src=x onerror="window.__xss=true">';
  const config = makeConfig({
    users: [
      { pseudo: `Alice${malicious}`, password: "alice-pass" },
      { pseudo: "Bob", password: "bob-pass" }
    ],
    vehicles: [{ name: malicious, batteryKwh: 60 }],
    chargers: [
      { id: "Borne", name: malicious, powerKw: 7.4, description: malicious },
      { id: "Mobile", name: "Chargeur mobile", powerKw: 3.7, description: "Prise" }
    ]
  });
  await setupApp(page, {
    config,
    initialReservations: {
      "20261229_HC1_Borne": {
        date: "2026-12-29", slotId: "HC1", chargerId: "Borne", user: malicious
      }
    }
  });
  await page.locator("#userSelect").selectOption({ label: `Alice${malicious}` });
  await page.locator("#passwordInput").fill("alice-pass");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.locator("#appSection")).toBeVisible();
  expect(await page.locator("img[onerror]").count()).toBe(0);
  expect(await page.evaluate(/**
   * Lit le marqueur global que le contenu malveillant aurait créé.
   * @returns {unknown} Valeur du marqueur, absente si aucun code injecté ne s'est exécuté.
   */ () => window.__xss)).toBeUndefined();
  await expect(page.locator("#chargersLegend")).toContainText(malicious);
});

test("copying diagnostics reports clipboard success", /**
 * Vérifie que la copie des diagnostics confirme le succès lorsque le presse-papiers est autorisé.
 * @param {Object} fixtures - Fixtures fournies au scénario par Playwright.
 * @param {import("@playwright/test").Page} fixtures.page - Page contrôlée pour ce scénario.
 * @param {import("@playwright/test").BrowserContext} fixtures.context - Contexte pour accorder les permissions.
 * @returns {Promise<void>} Résout après la vérification du message de succès.
 */ async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const backend = await setupApp(page);
  backend.statuses.GET = 503;
  await login(page);
  await expect(page.locator("#netDebugCard")).toBeVisible();
  await page.locator("#btnCopyDiag").click();
  await expect(page.locator("#toast")).toHaveText("Diagnostic copié");
});

test("falls back to manual copying when clipboard access is unavailable", /**
 * Vérifie que l'interface demande une copie manuelle sans accès au presse-papiers.
 * @param {import("@playwright/test").Page} page - Page Playwright du test.
 * @returns {Promise<void>} Résout après la vérification de l'avertissement de copie.
 */ async ({ page }) => {
  const backend = await setupApp(page);
  backend.networkErrors.add("GET");
  await login(page);
  await expect(page.locator("#netDebugCard")).toBeVisible();
  await page.evaluate(/**
   * Rend le presse-papiers indisponible pour simuler un navigateur sans permission.
   * @returns {void} Remplace la propriété clipboard dans la page.
   */ () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
  });
  await page.locator("#btnCopyDiag").click();
  await expect(page.locator("#toast")).toHaveText("Copie manuelle requise");
});

test("navigates through every top control and keeps the banner aligned to the centered day", /**
 * Vérifie chaque commande de navigation et l'alignement entre bannière et jour centré.
 * @param {import("@playwright/test").Page} page - Page Playwright du test.
 * @returns {Promise<void>} Résout après le parcours des commandes de date.
 */ async ({ page }) => {
  await setupApp(page);
  await login(page);
  await expectAgendaMatchesCenteredDay(page);

  const steps = [
    ["#btnNextDay", "2026-12-30"],
    ["#btnPrevDay", "2026-12-29"],
    ["#btnPrevWeek", "2026-12-22"],
    ["#btnNextWeek", "2026-12-29"],
    ["#btnToday", "2026-12-29"],
    ["#btnNextDay", "2026-12-30"],
    ["#btnNextWeek", "2027-01-06"],
    ["#btnPrevDay", "2027-01-05"],
    ["#btnPrevWeek", "2026-12-29"]
  ];

  for (const [button, expectedDate] of steps) {
    await page.locator(button).click();
    await expect(page.locator("#agendaGrid .day-col.is-selected")).toHaveAttribute("data-date", expectedDate);
    await expectAgendaMatchesCenteredDay(page);
  }
});

test("clicking preceding and following day cards selects and centers each clicked date", /**
 * Vérifie que les cartes voisines sélectionnées par clic sont centrées dans l'agenda.
 * @param {import("@playwright/test").Page} page - Page Playwright du test.
 * @returns {Promise<void>} Résout après les clics sur les cartes de jours.
 */ async ({ page }) => {
  await setupApp(page);
  await login(page);

  for (const offset of [4, -3, -6, 5]) {
    const date = await page.evaluate(
      /**
       * Calcule une date voisine à partir du jour actuellement sélectionné.
       * @param {number} days - Décalage en jours depuis la sélection.
       * @returns {string} Date voisine au format YYYY-MM-DD.
       */
      days => {
      const selectedDate = document.querySelector("#agendaGrid .day-col.is-selected").dataset.date;
        return addDays(selectedDate, days);
      },
      offset
    );
    await page.locator(`#agendaGrid .day-col[data-date="${date}"] .day-header`).click();
    await expect(page.locator("#agendaGrid .day-col.is-selected")).toHaveAttribute("data-date", date);
    await expectAgendaMatchesCenteredDay(page);
  }
});

test("keeps the banner and centered day synchronized across horizontal swipe-like scrolls and button clicks", /**
 * Vérifie la sélection centrée lors de gestes horizontaux et de clics de navigation.
 * @param {import("@playwright/test").Page} page - Page Playwright du test.
 * @returns {Promise<void>} Résout après les gestes simulés et les assertions d'alignement.
 */ async ({ page }) => {
  await setupApp(page);
  await login(page);
  const scroller = page.locator("#agendaScroll");
  const bounds = await scroller.boundingBox();
  const touch = await page.context().newCDPSession(page);
  await touch.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });

  for (const direction of [1, -1, 1, -1]) {
    const before = await scroller.evaluate(
      /**
       * Capture la position horizontale avant le geste tactile.
       * @param {HTMLElement} element - Zone de défilement de l'agenda.
       * @returns {number} Position de défilement initiale.
       */
      element => element.scrollLeft
    );
    const startX = bounds.x + bounds.width * (direction > 0 ? 0.8 : 0.2);
    const endX = bounds.x + bounds.width * (direction > 0 ? 0.2 : 0.8);
    const y = bounds.y + bounds.height / 2;
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: startX, y, id: 1 }]
    });
    for (let step = 1; step <= 5; step++) {
      await touch.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: startX + (endX - startX) * step / 5, y, id: 1 }]
      });
    }
    await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect.poll(/**
     * Lit la position horizontale après le geste pour attendre le défilement.
     * @returns {Promise<number>} Position de défilement actuelle.
     */ () => scroller.evaluate(
      /**
       * Renvoie la position horizontale du conteneur de l'agenda.
       * @param {HTMLElement} element - Zone de défilement inspectée.
       * @returns {number} Position de défilement horizontale.
       */
      element => element.scrollLeft
    )).not.toBe(before);
    await expectAgendaMatchesCenteredDay(page);
    await page.locator(direction > 0 ? "#btnNextDay" : "#btnPrevDay").click();
    await expectAgendaMatchesCenteredDay(page);
  }
  await touch.detach();
});

test("keeps day navigation correct over daylight-saving, month, and year transitions", /**
 * Vérifie les dates de navigation lors des changements d'heure, de mois et d'année.
 * @param {import("@playwright/test").Page} page - Page Playwright du test.
 * @returns {Promise<void>} Résout après les transitions calendaires simulées.
 */ async ({ page }) => {
  await setupApp(page);
  await login(page);
  await page.evaluate(/**
   * Positionne l'agenda sur une date d'essai avant les transitions horaires.
   * @returns {void} Met à jour la date et centre sa carte.
   */ () => {
    state.selectedDate = "2026-03-28";
    renderAgenda();
    scrollSelectedDayIntoView();
  });

  for (const [button, expectedDate] of [
    ["#btnNextDay", "2026-03-29"],
    ["#btnNextDay", "2026-03-30"],
    ["#btnNextWeek", "2026-04-06"],
    ["#btnNextWeek", "2026-04-13"],
    ["#btnNextWeek", "2026-04-20"]
  ]) {
    await page.locator(button).click();
    await expect(page.locator("#agendaGrid .day-col.is-selected")).toHaveAttribute("data-date", expectedDate);
    await expectAgendaMatchesCenteredDay(page);
  }

  await page.evaluate(/**
   * Positionne l'agenda à la veille du Nouvel An pour vérifier le changement d'année.
   * @returns {void} Met à jour la date et centre sa carte.
   */ () => {
    state.selectedDate = "2026-12-31";
    renderAgenda();
    scrollSelectedDayIntoView();
  });
  await page.locator("#btnNextDay").click();
  await expect(page.locator("#agendaGrid .day-col.is-selected")).toHaveAttribute("data-date", "2027-01-01");
  await expectAgendaMatchesCenteredDay(page);
});

test.describe("mobile viewport", /** Regroupe les scénarios exécutés sur un viewport mobile.
 * @returns {void} Déclare les paramètres et tests du groupe mobile.
 */ () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true
  });

  test("keeps all five navigation controls usable and the selected date centered", /**
   * Vérifie les cinq commandes de navigation et le centrage des jours sur mobile.
   * @param {import("@playwright/test").Page} page - Page Playwright du test mobile.
   * @returns {Promise<void>} Résout après les vérifications de navigation mobile.
   */ async ({ page }) => {
    await setupApp(page);
    await login(page);

    for (const selector of ["#btnPrevWeek", "#btnPrevDay", "#btnToday", "#btnNextDay", "#btnNextWeek"]) {
      await expect(page.locator(selector)).toBeVisible();
    }

    for (const [selector, expectedDate] of [
      ["#btnNextWeek", "2027-01-05"],
      ["#btnPrevDay", "2027-01-04"],
      ["#btnPrevWeek", "2026-12-28"],
      ["#btnToday", "2026-12-29"]
    ]) {
      await page.locator(selector).click();
      await expect(page.locator("#agendaGrid .day-col.is-selected")).toHaveAttribute("data-date", expectedDate);
      await expectAgendaMatchesCenteredDay(page);
    }

    await page.locator('#agendaGrid .day-col[data-date="2027-01-02"] .day-header').click();
    await expect(page.locator("#agendaGrid .day-col.is-selected")).toHaveAttribute("data-date", "2027-01-02");
    await expectAgendaMatchesCenteredDay(page);
  });
});
