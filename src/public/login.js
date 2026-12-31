(() => {
  const form = document.getElementById("login-form");
  const error = document.getElementById("login-error");
  fetch("/api/public-info").then(r => r.json()).then(info => {
    if (!info.demo) return;
    document.getElementById("demo-credentials").hidden = false;
    document.getElementById("demo-text").textContent =
      "Username: " + info.username + " · Password: " + info.password;
    document.getElementById("fill-demo").addEventListener("click", () => {
      form.elements.username.value = info.username;
      form.elements.password.value = info.password;
      form.querySelector("button").focus();
    });
  }).catch(() => {});
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    error.hidden = true;
    const button = form.querySelector("button");
    button.disabled = true;
    try {
      const r = await fetch("/api/login", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Requested-With": "reviews-dashboard" },
        body: JSON.stringify({ username: form.elements.username.value, password: form.elements.password.value }),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || "Could not sign in.");
      location.href = "/dashboard";
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
      button.disabled = false;
    }
  });
})();
