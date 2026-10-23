import { mount } from "svelte";
import "./app.css";
import App from "./App.svelte";
import { initTransport } from "./api.ts";
import { initialTheme } from "./lib/theme.ts";

document.documentElement.dataset.theme = initialTheme();

const target = document.getElementById("app");
if (!target) throw new Error("#app missing");

void initTransport().then(() => mount(App, { target }));
