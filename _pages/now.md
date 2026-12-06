---
permalink: /now/
title: "Now"
excerpt: "What I am working on, writing, and playing with right now."
author_profile: false
wide: true
page_class: "now-page"
---

<header class="subpage-hero subpage-hero--now">
  <div>
    <p class="subpage-hero__eyebrow">Updated 6 December 2026</p>
    <h1>Now</h1>
    <p class="subpage-hero__lead">
      What I am working on this season, what I have been writing, and a few small things I built for this site.
    </p>
  </div>
  <aside class="now-signal" aria-label="Current focus">
    <span><i aria-hidden="true"></i> Current focus</span>
    <strong>Making large models cheaper to run</strong>
    <p>Interning on the foundation-model team at 360 before starting my Ph.D. at Peking University in 2027.</p>
  </aside>
</header>

<section class="now-grid" aria-label="Current activities">
  <article class="now-card">
    <p class="now-card__label">Research</p>
    <h2>Fewer tokens, smaller caches</h2>
    <p>Deciding which visual tokens and which KV-cache entries a model can drop, and measuring the speedup end to end instead of in FLOPs.</p>
    <div class="now-card__tags"><span>Token pruning</span><span>KV cache</span><span>Multimodal LLMs</span></div>
  </article>

  <article class="now-card">
    <p class="now-card__label">Research</p>
    <h2>Post-training with a teacher</h2>
    <p>Studying on-policy distillation: when a student learns from its own samples, which teacher signals actually transfer.</p>
    <div class="now-card__tags"><span>On-policy distillation</span><span>RL</span><span>Post-training</span></div>
  </article>

  <article class="now-card">
    <p class="now-card__label">Personal</p>
    <h2>Writing things down</h2>
    <p>Notes on travel, experiments that went wrong in instructive ways, and small theories of daily life.</p>
    <div class="now-card__tags"><span>Journal</span><span>Notes</span><span>Sleep</span></div>
  </article>
</section>

<section class="open-questions" aria-labelledby="open-questions-title">
  <div class="open-questions__heading">
    <p>Questions</p>
    <h2 id="open-questions-title">What I keep asking</h2>
  </div>
  <ol>
    <li>
      <span>01</span>
      <p>When a method removes 80% of the tokens, how much of the saving survives a real serving stack with batching?</p>
    </li>
    <li>
      <span>02</span>
      <p>Can a selector decide what to keep without looking at the question, and when must it look?</p>
    </li>
    <li>
      <span>03</span>
      <p>In distillation, does the student need the teacher's full distribution, or only to know where it is wrong?</p>
    </li>
  </ol>
</section>

{% assign now_posts = site.diary | sort: "date" | reverse %}
<section class="open-questions now-recent" aria-labelledby="now-recent-title">
  <div class="open-questions__heading">
    <p>Journal</p>
    <h2 id="now-recent-title">Recently written</h2>
  </div>
  <ol>
    {% for post in now_posts limit: 3 %}
    <li>
      <span>{{ post.date | date: "%m.%d" }}</span>
      <p><a href="{{ post.url | relative_url }}">{{ post.title }}</a>{% if post.subtitle %} — {{ post.subtitle }}{% endif %}</p>
    </li>
    {% endfor %}
  </ol>
</section>

<section class="now-links" aria-label="Things to try">
  <a href="{{ '/playground/' | relative_url }}"><span>Playground</span><strong>Prune the visual tokens of an image and watch the KV cache shrink.</strong></a>
  <a href="{{ '/play/gpu-queue/' | relative_url }}"><span>Queue Runner</span><strong>A two-minute game about keeping a GPU cluster busy before the deadline.</strong></a>
  <a href="#terminal" data-yx-open="terminal"><span>Terminal</span><strong>Press <kbd>`</kbd> anywhere on this site, or <kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>K</kbd> to search.</strong></a>
</section>
