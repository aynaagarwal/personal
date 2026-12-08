// In-browser SMS simulator: talks to /api/sim/* with a fake "sim:" number.
const thread = document.getElementById("thread");
const form = document.getElementById("composer");
const input = document.getElementById("text");
const photo = document.getElementById("photo");
const attached = document.getElementById("attached");
const who = document.getElementById("who");

let phone = localStorage.getItem("simPhone");
if (!phone) {
  phone = "sim:" + Math.random().toString().slice(2, 12);
  localStorage.setItem("simPhone", phone);
}
who.textContent = phone;
let imageData = null;

function render(log) {
  thread.innerHTML = "";
  for (const m of log) {
    const div = document.createElement("div");
    div.className = `bubble ${m.dir}`;
    div.textContent = (m.images ? "📷 [photo] " : "") + (m.text || "");
    thread.appendChild(div);
  }
  thread.scrollTop = thread.scrollHeight;
}

async function refresh() {
  const res = await fetch(`/api/sim/log?phone=${encodeURIComponent(phone)}`);
  render((await res.json()).log);
}

photo.addEventListener("change", () => {
  const file = photo.files[0];
  if (!file) return;
  // Downscale large phone photos before sending (keeps requests small).
  const img = new Image();
  img.onload = () => {
    const scale = Math.min(1, 1280 / Math.max(img.width, img.height));
    const c = document.createElement("canvas");
    c.width = img.width * scale;
    c.height = img.height * scale;
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    imageData = c.toDataURL("image/jpeg", 0.85);
    attached.textContent = `📷 ${file.name} attached`;
  };
  img.src = URL.createObjectURL(file);
});

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (!text && !imageData) return;
  const btn = form.querySelector("button");
  btn.disabled = true;
  btn.textContent = "…";
  const res = await fetch("/api/sim/send", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone, text, image: imageData }),
  });
  render((await res.json()).log);
  input.value = "";
  imageData = null;
  photo.value = "";
  attached.textContent = "";
  btn.disabled = false;
  btn.textContent = "Send";
});

document.getElementById("reset").addEventListener("click", (e) => {
  e.preventDefault();
  localStorage.removeItem("simPhone");
  location.reload();
});

refresh();
setInterval(refresh, 4000); // picks up thank-you texts sent from the coordinator dashboard
