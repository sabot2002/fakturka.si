let helpArticles = [];
let editingHelpArticleId = "";
let creatingHelpArticleId = "";
let helpGalleryCategories = [];
let helpGalleryImages = [];
let helpGalleryFilter = "";
let helpGallerySelectMode = false;

document.addEventListener("DOMContentLoaded", () => {
  document.getElementById("addHelpArticleButton").addEventListener("click", () => {
    openHelpEditor();
  });
  document.getElementById("closeHelpEditorButton").addEventListener("click", closeHelpEditor);
  document.getElementById("cancelHelpEditorButton").addEventListener("click", closeHelpEditor);
  document.getElementById("helpEditorForm").addEventListener("submit", saveHelpArticle);
  document.getElementById("helpArticles").addEventListener("click", handleHelpArticleAction);
  document.getElementById("openHelpGalleryButton").addEventListener("click", () => openHelpGallery(false));
  document.getElementById("closeHelpGalleryButton").addEventListener("click", closeHelpGallery);
  document.getElementById("insertHelpImageButton").addEventListener("click", () => openHelpGallery(true));
  document.getElementById("helpGalleryCategoryForm").addEventListener("submit", createHelpGalleryCategory);
  document.getElementById("helpGalleryUploadForm").addEventListener("submit", uploadHelpGalleryImage);
  document.querySelector('#helpGalleryUploadForm input[name="image"]').addEventListener("change", setHelpGalleryUploadTitle);
  document.getElementById("helpGalleryLinkForm").addEventListener("submit", addHelpGalleryLink);
  document.getElementById("helpGalleryFilter").addEventListener("change", handleHelpGalleryFilter);
  document.getElementById("helpGalleryCategories").addEventListener("click", handleHelpGalleryCategoryAction);
  document.getElementById("helpGalleryItems").addEventListener("click", handleHelpGalleryImageAction);
  document.getElementById("helpGalleryItems").addEventListener("change", handleHelpGalleryCategoryChange);
  void loadHelpArticles();
});

function setHelpStatus(message, isError = false, targetId = "helpStatus") {
  const status = document.getElementById(targetId);
  status.textContent = message || "";
  status.classList.toggle("error", isError);
}

async function requestHelpApi(url, options = {}) {
  const isFormData = typeof FormData !== "undefined" && options.body instanceof FormData;
  const response = await fetch(url, {
    ...options,
    headers: {
      ...(options.body && !isFormData ? { "Content-Type": "application/json" } : {}),
      ...options.headers,
    },
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Požiadavka na Pomoc zlyhala.");
  return result;
}

async function loadHelpArticles() {
  setHelpStatus("Načítavam pomoc…");
  try {
    const [articleResult, galleryResult] = await Promise.all([
      requestHelpApi("/api/help/articles"),
      requestHelpApi("/api/help/gallery"),
    ]);
    helpArticles = Array.isArray(articleResult.articles) ? articleResult.articles : [];
    helpGalleryCategories = Array.isArray(galleryResult.categories) ? galleryResult.categories : [];
    helpGalleryImages = Array.isArray(galleryResult.images) ? galleryResult.images : [];
    renderHelpGallery();
    renderHelpArticles();
    setHelpStatus(helpArticles.length ? "" : "Zatiaľ tu nie je žiadny obsah.");
  } catch (error) {
    setHelpStatus(error.message, true);
  }
}

function safeHelpHref(value) {
  const href = String(value || "").trim();
  if (!href) return "";
  if (href.startsWith("/") && !href.startsWith("//") && !href.includes("\\")) return href;
  try {
    const url = new URL(href);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : "";
  } catch {
    return "";
  }
}

function renderHelpArticles() {
  const container = document.getElementById("helpArticles");
  container.replaceChildren();
  for (const article of helpArticles) {
    const card = document.createElement("article");
    card.className = "help-article";
    card.dataset.articleId = article.id;

    const heading = document.createElement("div");
    heading.className = "help-article-heading";
    const title = document.createElement("h2");
    title.textContent = article.title;
    heading.appendChild(title);

    const actions = document.createElement("div");
    actions.className = "help-article-actions";
    const editButton = document.createElement("button");
    editButton.type = "button";
    editButton.dataset.helpAction = "edit";
    editButton.textContent = "Upraviť";
    actions.appendChild(editButton);
    if (!article.isBuiltin) {
      const deleteButton = document.createElement("button");
      deleteButton.type = "button";
      deleteButton.dataset.helpAction = "delete";
      deleteButton.textContent = "Vymazať";
      actions.appendChild(deleteButton);
    }
    heading.appendChild(actions);
    card.appendChild(heading);

    const body = document.createElement("p");
    const hasInlineImage = renderHelpArticleBody(body, article);
    card.appendChild(body);

    if (article.hasImage && !hasInlineImage) {
      const image = document.createElement("img");
      image.className = "help-article-image";
      image.alt = article.title;
      image.loading = "lazy";
      image.decoding = "async";
      image.src = `/api/help/articles/${encodeURIComponent(article.id)}/image`;
      card.appendChild(image);
    }

    const href = safeHelpHref(article.linkUrl);
    if (href) {
      const link = document.createElement("a");
      link.className = "help-article-link";
      link.href = href;
      link.textContent = article.linkLabel || "Otvoriť odkaz";
      if (/^https?:\/\//i.test(href) && new URL(href).origin !== window.location.origin) {
        link.target = "_blank";
        link.rel = "noopener noreferrer";
      }
      card.appendChild(link);
    }

    if (!article.isBuiltin) {
      const metadata = document.createElement("p");
      metadata.className = "help-article-meta";
      const author = article.updatedBy || article.createdBy;
      metadata.textContent = author
        ? `Doplnil: ${author}${article.updatedAt ? ` · Upravené ${new Date(article.updatedAt).toLocaleString("sk-SK")}` : ""}`
        : "";
      card.appendChild(metadata);
    }
    container.appendChild(card);
  }
}

function decodeHelpAttribute(value) {
  return value.replace(/&(?:amp|quot|lt|gt|#39);/g, (entity) => ({
    "&amp;": "&",
    "&quot;": "\"",
    "&lt;": "<",
    "&gt;": ">",
    "&#39;": "'",
  })[entity]);
}

function renderHelpArticleBody(container, article) {
  const body = String(article.body || "");
  const imagePattern = /<img\s+src="([^"]+)"\s+alt="([^"]*)"\s*\/?>/gi;
  const matches = [...body.matchAll(imagePattern)];
  const validImages = matches.filter((match) => isSafeHelpArticleImageSource(
    decodeHelpAttribute(match[1]),
    article,
  ));
  if (!validImages.length) {
    container.textContent = body;
    return false;
  }

  container.textContent = "";
  let cursor = 0;
  for (const match of matches) {
    container.appendChild(document.createTextNode(body.slice(cursor, match.index)));
    const source = decodeHelpAttribute(match[1]);
    if (!isSafeHelpArticleImageSource(source, article)) {
      container.appendChild(document.createTextNode(match[0]));
    } else {
      const image = document.createElement("img");
      image.className = "help-article-image";
      image.alt = decodeHelpAttribute(match[2]);
      image.loading = "lazy";
      image.decoding = "async";
      image.referrerPolicy = "no-referrer";
      image.src = source;
      container.appendChild(image);
    }
    cursor = match.index + match[0].length;
  }
  container.appendChild(document.createTextNode(body.slice(cursor)));
  return true;
}

function isSafeHelpArticleImageSource(source, article) {
  const legacySource = `/api/help/articles/${encodeURIComponent(article.id)}/image`;
  if (article.hasImage && source === legacySource) return true;
  return helpGalleryImages.some((image) => image.source === source);
}

function openHelpEditor(article = null) {
  const form = document.getElementById("helpEditorForm");
  form.reset();
  editingHelpArticleId = article?.id || "";
  creatingHelpArticleId = article ? "" : window.crypto.randomUUID();
  document.getElementById("helpEditorTitle").textContent = article
    ? "Upraviť článok Pomoci"
    : "Pridať vysvetlenie";
  document.getElementById("saveHelpArticleButton").textContent = article ? "Uložiť zmeny" : "Uložiť";
  document.getElementById("helpArticleId").value = article?.id || creatingHelpArticleId;
  document.getElementById("helpArticleTitle").value = article?.title || "";
  document.getElementById("helpArticleBody").value = article?.body || "";
  document.getElementById("helpArticleLinkLabel").value = article?.linkLabel || "";
  document.getElementById("helpArticleLinkUrl").value = article?.linkUrl || "";
  setHelpStatus("", false, "helpEditorStatus");
  document.getElementById("helpEditorDialog").showModal();
  document.getElementById("helpArticleTitle").focus();
}

function closeHelpEditor() {
  document.getElementById("helpEditorDialog").close();
  document.getElementById("helpArticleId").value = "";
  creatingHelpArticleId = "";
  editingHelpArticleId = "";
}

function escapeHelpAttribute(value) {
  return String(value).replace(/[&"<>]/g, (character) => ({
    "&": "&amp;",
    "\"": "&quot;",
    "<": "&lt;",
    ">": "&gt;",
  })[character]);
}

async function saveHelpArticle(event) {
  event.preventDefault();
  const button = document.getElementById("saveHelpArticleButton");
  button.disabled = true;
  setHelpStatus("Ukladám do databázy…", false, "helpEditorStatus");
  try {
    const isEditing = Boolean(editingHelpArticleId);
    const url = isEditing
      ? `/api/help/articles/${encodeURIComponent(editingHelpArticleId)}`
      : "/api/help/articles";
    const body = new FormData();
    body.set("title", document.getElementById("helpArticleTitle").value);
    body.set("id", document.getElementById("helpArticleId").value);
    body.set("body", document.getElementById("helpArticleBody").value);
    body.set("linkLabel", document.getElementById("helpArticleLinkLabel").value);
    body.set("linkUrl", document.getElementById("helpArticleLinkUrl").value);
    const result = await requestHelpApi(url, {
      method: isEditing ? "PATCH" : "POST",
      body,
    });
    const index = helpArticles.findIndex((article) => article.id === result.article.id);
    if (index >= 0) helpArticles[index] = result.article;
    else helpArticles.push(result.article);
    closeHelpEditor();
    renderHelpArticles();
    setHelpStatus("Text Pomoci bol uložený do databázy.");
  } catch (error) {
    setHelpStatus(error.message, true, "helpEditorStatus");
  } finally {
    button.disabled = false;
  }
}

async function openHelpGallery(selectMode) {
  helpGallerySelectMode = selectMode;
  document.getElementById("helpGallerySelectHint").hidden = !selectMode;
  document.getElementById("helpGalleryDialog").showModal();
  await loadHelpGallery();
}

function closeHelpGallery() {
  document.getElementById("helpGalleryDialog").close();
  helpGallerySelectMode = false;
}

async function loadHelpGallery() {
  setHelpStatus("Načítavam galériu…", false, "helpGalleryStatus");
  try {
    const result = await requestHelpApi("/api/help/gallery");
    helpGalleryCategories = Array.isArray(result.categories) ? result.categories : [];
    helpGalleryImages = Array.isArray(result.images) ? result.images : [];
    renderHelpGallery();
    renderHelpArticles();
    setHelpStatus("", false, "helpGalleryStatus");
  } catch (error) {
    setHelpStatus(error.message, true, "helpGalleryStatus");
  }
}

function appendGalleryCategoryOptions(select, selectedId = "") {
  select.replaceChildren();
  const noCategory = document.createElement("option");
  noCategory.value = "";
  noCategory.textContent = "Bez kategórie";
  select.appendChild(noCategory);
  for (const category of helpGalleryCategories) {
    const option = document.createElement("option");
    option.value = category.id;
    option.textContent = category.name;
    option.selected = category.id === selectedId;
    select.appendChild(option);
  }
}

function renderHelpGallery() {
  const filter = document.getElementById("helpGalleryFilter");
  const selectedFilter = helpGalleryFilter;
  filter.replaceChildren();
  const allOption = document.createElement("option");
  allOption.value = "";
  allOption.textContent = "Všetky kategórie";
  filter.appendChild(allOption);
  for (const category of helpGalleryCategories) {
    const option = document.createElement("option");
    option.value = category.id;
    option.textContent = category.name;
    filter.appendChild(option);
  }
  helpGalleryFilter = helpGalleryCategories.some((category) => category.id === selectedFilter)
    ? selectedFilter
    : "";
  filter.value = helpGalleryFilter;

  for (const form of [
    document.getElementById("helpGalleryUploadForm"),
    document.getElementById("helpGalleryLinkForm"),
  ]) {
    const select = form.elements.categoryId;
    const selectedId = select.value;
    appendGalleryCategoryOptions(select, selectedId);
  }

  const categoryContainer = document.getElementById("helpGalleryCategories");
  categoryContainer.replaceChildren();
  for (const category of helpGalleryCategories) {
    const row = document.createElement("div");
    row.className = "help-gallery-category";
    const name = document.createElement("span");
    name.textContent = category.name;
    row.appendChild(name);
    for (const [action, label] of [["rename-category", "Premenovať"], ["delete-category", "Odstrániť"]]) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.galleryAction = action;
      button.dataset.categoryId = category.id;
      button.textContent = label;
      row.appendChild(button);
    }
    categoryContainer.appendChild(row);
  }

  const container = document.getElementById("helpGalleryItems");
  container.replaceChildren();
  const images = helpGalleryFilter
    ? helpGalleryImages.filter((image) => image.categoryId === helpGalleryFilter)
    : helpGalleryImages;
  if (!images.length) {
    const empty = document.createElement("p");
    empty.className = "help-gallery-empty";
    empty.textContent = "V tejto kategórii zatiaľ nie sú žiadne obrázky.";
    container.appendChild(empty);
    return;
  }

  for (const image of images) {
    const card = document.createElement("article");
    card.className = "help-gallery-image";
    card.dataset.imageId = image.id;
    const preview = document.createElement("img");
    preview.src = image.source;
    preview.alt = image.altText || image.title;
    preview.loading = "lazy";
    preview.decoding = "async";
    preview.referrerPolicy = "no-referrer";
    card.appendChild(preview);

    const title = document.createElement("strong");
    title.textContent = image.title;
    card.appendChild(title);
    const description = document.createElement("small");
    description.textContent = image.isExternal ? "Externý HTTPS odkaz" : "Uložené v databáze";
    card.appendChild(description);

    const categorySelect = document.createElement("select");
    categorySelect.dataset.galleryImageCategory = image.id;
    categorySelect.setAttribute("aria-label", `Kategória obrázka ${image.title}`);
    appendGalleryCategoryOptions(categorySelect, image.categoryId);
    card.appendChild(categorySelect);

    const actions = document.createElement("div");
    actions.className = "help-gallery-image-actions";
    if (helpGallerySelectMode) {
      const selectButton = document.createElement("button");
      selectButton.type = "button";
      selectButton.dataset.galleryAction = "insert-image";
      selectButton.dataset.imageId = image.id;
      selectButton.className = "help-button-primary";
      selectButton.textContent = "Vložiť do článku";
      actions.appendChild(selectButton);
    }
    const deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.dataset.galleryAction = "delete-image";
    deleteButton.dataset.imageId = image.id;
    deleteButton.textContent = "Odstrániť";
    actions.appendChild(deleteButton);
    card.appendChild(actions);
    container.appendChild(card);
  }
}

function handleHelpGalleryFilter(event) {
  helpGalleryFilter = event.target.value;
  renderHelpGallery();
}

async function createHelpGalleryCategory(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    await requestHelpApi("/api/help/gallery/categories", {
      method: "POST",
      body: JSON.stringify({ name: form.elements.name.value }),
    });
    form.reset();
    await loadHelpGallery();
  } catch (error) {
    setHelpStatus(error.message, true, "helpGalleryStatus");
  } finally {
    button.disabled = false;
  }
}

function setHelpGalleryUploadTitle(event) {
  const file = event.target.files?.[0];
  const title = document.querySelector('#helpGalleryUploadForm input[name="title"]');
  if (file && !title.value.trim()) title.value = file.name.replace(/\.[^.]+$/, "");
}

async function uploadHelpGalleryImage(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    await requestHelpApi("/api/help/gallery/images", {
      method: "POST",
      body: new FormData(form),
    });
    form.reset();
    await loadHelpGallery();
  } catch (error) {
    setHelpStatus(error.message, true, "helpGalleryStatus");
  } finally {
    button.disabled = false;
  }
}

async function addHelpGalleryLink(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    await requestHelpApi("/api/help/gallery/links", {
      method: "POST",
      body: JSON.stringify({
        url: form.elements.url.value,
        title: form.elements.title.value,
        altText: form.elements.altText.value,
        categoryId: form.elements.categoryId.value,
      }),
    });
    form.reset();
    await loadHelpGallery();
  } catch (error) {
    setHelpStatus(error.message, true, "helpGalleryStatus");
  } finally {
    button.disabled = false;
  }
}

async function handleHelpGalleryCategoryAction(event) {
  const button = event.target.closest("[data-gallery-action]");
  if (!button) return;
  const category = helpGalleryCategories.find((item) => item.id === button.dataset.categoryId);
  if (!category) return;
  try {
    if (button.dataset.galleryAction === "rename-category") {
      const name = window.prompt("Nový názov kategórie:", category.name);
      if (name === null) return;
      await requestHelpApi(`/api/help/gallery/categories/${encodeURIComponent(category.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ name }),
      });
    } else if (button.dataset.galleryAction === "delete-category") {
      if (!window.confirm(`Odstrániť kategóriu „${category.name}“? Obrázky zostanú v galérii bez kategórie.`)) return;
      await requestHelpApi(`/api/help/gallery/categories/${encodeURIComponent(category.id)}`, {
        method: "DELETE",
      });
      if (helpGalleryFilter === category.id) helpGalleryFilter = "";
    } else {
      return;
    }
    await loadHelpGallery();
  } catch (error) {
    setHelpStatus(error.message, true, "helpGalleryStatus");
  }
}

async function handleHelpGalleryCategoryChange(event) {
  const select = event.target.closest("[data-gallery-image-category]");
  if (!select) return;
  try {
    await requestHelpApi(
      `/api/help/gallery/images/${encodeURIComponent(select.dataset.galleryImageCategory)}/category`,
      {
        method: "PATCH",
        body: JSON.stringify({ categoryId: select.value }),
      },
    );
    await loadHelpGallery();
  } catch (error) {
    setHelpStatus(error.message, true, "helpGalleryStatus");
  }
}

async function handleHelpGalleryImageAction(event) {
  const button = event.target.closest("[data-gallery-action]");
  if (!button) return;
  const image = helpGalleryImages.find((item) => item.id === button.dataset.imageId);
  if (!image) return;
  try {
    if (button.dataset.galleryAction === "insert-image") {
      insertGalleryImageAtCursor(image);
      closeHelpGallery();
      setHelpStatus("Obrázok bol vložený do textu.", false, "helpEditorStatus");
      return;
    }
    if (button.dataset.galleryAction !== "delete-image") return;
    if (!window.confirm(`Odstrániť obrázok „${image.title}“ z galérie?`)) return;
    await requestHelpApi(`/api/help/gallery/images/${encodeURIComponent(image.id)}`, {
      method: "DELETE",
    });
    await loadHelpGallery();
  } catch (error) {
    setHelpStatus(error.message, true, "helpGalleryStatus");
  }
}

function insertGalleryImageAtCursor(image) {
  const markup = `<img src="${escapeHelpAttribute(image.source)}" alt="${escapeHelpAttribute(image.altText)}"/>`;
  const text = document.getElementById("helpArticleBody");
  const start = text.selectionStart;
  const end = text.selectionEnd;
  text.value = `${text.value.slice(0, start)}${markup}${text.value.slice(end)}`;
  text.focus();
  text.setSelectionRange(start + markup.length, start + markup.length);
}

async function handleHelpArticleAction(event) {
  const button = event.target.closest("[data-help-action]");
  if (!button) return;
  const card = button.closest("[data-article-id]");
  const article = helpArticles.find((item) => item.id === card?.dataset.articleId);
  if (!article) return;

  if (button.dataset.helpAction === "edit") {
    openHelpEditor(article);
    return;
  }
  if (button.dataset.helpAction !== "delete" || article.isBuiltin) return;
  if (!window.confirm(`Naozaj chcete vymazať „${article.title}“?`)) return;

  button.disabled = true;
  setHelpStatus("Mažem doplnenie…");
  try {
    await requestHelpApi(`/api/help/articles/${encodeURIComponent(article.id)}`, { method: "DELETE" });
    helpArticles = helpArticles.filter((item) => item.id !== article.id);
    renderHelpArticles();
    setHelpStatus("Doplnenie bolo vymazané.");
  } catch (error) {
    button.disabled = false;
    setHelpStatus(error.message, true);
  }
}
