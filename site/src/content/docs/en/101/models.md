---
title: Models and Providers
description: MailAgent comes with a catalog of 18 providers and about 500 models, updated online every day. Add your own providers and keys, and choose a model for each chat.
---

MailAgent isn't tied to any one model service. You set up your own providers and keys in Settings, and everything that uses AI (chat, email classification, reports, picking up memories, and so on) chooses its models from there.

## The model catalog

**Settings → Models & AI → "Model providers"** comes with details on 18 providers and about 500 models: name, description, context length, maximum output, price, and what each one supports (vision, tool calling, reasoning). The catalog is updated online once a day. The App checks for updates when it starts and every 6 hours after that. Whatever it downloads is saved on your computer, so it keeps using the last copy when you're offline.

The catalog is only for reference. A provider being listed doesn't mean you have it set up; to use a model, you still need to add its provider and enter a key.

## Add a provider

Click "Add" and choose a template:

- **Official APIs**: Anthropic, OpenAI, Google Gemini, DeepSeek, and OpenRouter. Their own protocols are supported; leave the address empty to use the official one.
- **OpenAI-compatible services in China**: Qwen (DashScope), Zhipu GLM, Moonshot Kimi, MiniMax, Doubao (Volcano Ark), and SiliconFlow, with the address already filled in.
- **OpenAI-compatible services elsewhere**: OpenCode Zen, Groq, Mistral AI, and xAI (Grok), also with the address filled in.
- **Models on your own computer**: Ollama and LM Studio. No key needed.
- **Fully custom**: "Custom OpenAI-compatible" and "Custom Anthropic-compatible". Enter your own address to connect anything that speaks either protocol, such as a relay you host yourself.

There are five connection protocols (Anthropic, OpenAI, OpenAI-compatible, Google, and DeepSeek), plus OpenRouter as its own option. Keys are stored encrypted on your computer. The App only ever shows the last 4 characters, and the full key never appears in a log or an API response.

After adding a provider, click "Test connection" and you'll know within seconds whether it works. "Fetch model list" gets the available models from the provider. If a relay doesn't pass its model list along, you can add model IDs by hand and fill in details like context length and maximum output.

## Choosing a model

The model picker groups models by provider, with brand icons, what each one supports (vision, tool calling, reasoning), and context length. Hover over a model for more: limits, price, release date, and knowledge cutoff.

**Each chat remembers its own model.** Changing the model in one chat doesn't affect the others, and you can switch partway through a chat, using a fast model for simple questions and a stronger one for complicated ones.

## Global default and fallback models

**Settings → Models & AI → "Default models"** has a "Global default model", used by chat and by any background task that doesn't have its own. Below it are "Fallback models". If the default model fails because it's unavailable, its key is missing, or the provider refuses the request, these are tried in order. Each custom agent, and follow-up on each matter, can either use these global settings or have its own model and fallbacks.

## Custom headers

If a provider needs extra headers on each request, add them in that provider's settings. For safety, their values aren't shown again; to change one, type it in again. Some providers need particular headers that MailAgent adds for you, such as the session header OpenCode requires. If you set a header with the same name yourself, your value wins.

## Masking private details before they're sent

Each provider has an "Outbound privacy masking" switch. When it's on, API keys, ID numbers, phone numbers, email addresses, and anything matching your own rules are replaced with placeholders on your computer before a request goes to that provider, then put back when the reply arrives. Set up the rules under **Settings → Models & AI → "Outbound privacy masking"**. Text inside images isn't masked.

## Image models

Creating and editing images in chat (the `generate_image` tool) needs its own image model. It has to come from OpenAI or an OpenAI-compatible provider, since those are the only two protocols with an image interface so far. You can choose from the enabled models of matching providers in "Model providers", such as `gpt-image-1`. If none is set, asking for an image in chat tells you to set one here first.

## Tracking down errors

When a model call fails, the App shows the actual reason, including the HTTP status code and what the provider returned, instead of a vague "something went wrong". The same details are written to the backend log `ai-gateway.log`, which is the place to look when you're dealing with rate limits or a key that has stopped working.
