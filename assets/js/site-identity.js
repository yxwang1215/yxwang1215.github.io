---
layout: null
sitemap: false
---
/* The identity the terminal's personal commands (contact, cv, whoami...) read.
   Pages built by the default layout set it inline; standalone pages, which are
   not run through a layout, load this file before site-extras.js. */
window.YX_SITE = window.YX_SITE || {% include yx-site-payload.js %};
