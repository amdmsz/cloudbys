<template>
  <div class="content-box" ref="contentBox">
    <div ref="container" class="content-html"></div>
  </div>
</template>

<script setup>
import { ref, onMounted, watch } from 'vue'

const props = defineProps({
  html: {
    type: String,
    required: true
  }
})

const container = ref(null)
const contentBox = ref(null)
let shadowRoot = null

const FORBIDDEN_TAGS = [
  'script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet',
  'base', 'meta', 'link', 'form', 'input', 'button', 'textarea', 'select',
  'portal', 'foreignObject', 'animate', 'animateMotion', 'animateTransform',
  'set', 'audio', 'video', 'source', 'track'
]

const URL_ATTRS = new Set(['href', 'src', 'xlink:href', 'action', 'formaction', 'background', 'poster', 'data'])
const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|jpg|gif|webp|bmp);base64,[a-z0-9+/=\s]+$/i

function sanitizeCssText(css) {
  if (!css || typeof css !== 'string') return ''
  return css
    .replace(/@import[^;{}]*(?:;|$)/gi, '')
    .replace(/expression\s*\([^)]*\)/gi, '')
    .replace(/url\s*\(\s*['"]?\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^)]*\)/gi, 'none')
}

function sanitizeInlineStyleDeclaration(decl) {
  if (!decl || typeof decl !== 'string') return ''
  if (/[<>{}]|expression\s*\(|(?:javascript|vbscript)\s*:|-moz-binding|behavior\s*:/i.test(decl)) {
    return ''
  }
  return decl
}

function sanitizeEmailHtml(rawHtml) {
  const doc = new DOMParser().parseFromString(String(rawHtml || ''), 'text/html')
  const rawBodyStyle = doc.body?.getAttribute('style') || ''
  const safeBodyStyle = sanitizeInlineStyleDeclaration(rawBodyStyle)

  doc.querySelectorAll(FORBIDDEN_TAGS.join(',')).forEach(el => el.remove())

  // Preserve safe <style> blocks from <head> inside <body> if present
  const headStyles = []
  doc.head?.querySelectorAll('style').forEach(styleEl => {
    const cleaned = sanitizeCssText(styleEl.textContent || '')
    if (cleaned) headStyles.push(cleaned)
  })

  doc.body?.querySelectorAll('*').forEach(el => {
    if (el.tagName.toLowerCase() === 'style') {
      el.textContent = sanitizeCssText(el.textContent || '')
    }
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase()
      const val = attr.value || ''
      if (name.startsWith('on') || name === 'srcdoc' || name === 'formaction') {
        el.removeAttribute(attr.name)
        continue
      }
      if (URL_ATTRS.has(name)) {
        const compact = val.replace(/[\u0000-\u0020\s]+/g, '')
        const lower = compact.toLowerCase()
        if (
          lower.startsWith('javascript:') ||
          lower.startsWith('vbscript:') ||
          (lower.startsWith('data:') && !(name === 'src' && SAFE_DATA_IMAGE_RE.test(compact)))
        ) {
          el.removeAttribute(attr.name)
          continue
        }
      }
      if (name === 'style' && !sanitizeInlineStyleDeclaration(val) && val.trim() !== '') {
        el.removeAttribute(attr.name)
      }
    }
    if (el.tagName.toLowerCase() === 'a') {
      el.setAttribute('rel', 'noopener noreferrer')
      if (!el.getAttribute('target')) {
        el.setAttribute('target', '_blank')
      }
    }
  })

  return {
    safeBodyStyle,
    headStyles,
    cleanedHtml: doc.body ? doc.body.innerHTML : ''
  }
}

function updateContent() {
  if (!shadowRoot) return;

  const { safeBodyStyle, headStyles, cleanedHtml } = sanitizeEmailHtml(props.html)

  const styleEl = document.createElement('style')
  styleEl.textContent = `
      :host {
        all: initial;
        width: 100%;
        height: 100%;
        font-family: -apple-system, Inter, BlinkMacSystemFont,
                    'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
        font-size: 14px;
        line-height: 1.5;
        color: #13181D;
        word-break: break-word;
      }

      h1, h2, h3, h4 {
          font-size: 18px;
          font-weight: 700;
      }

      p {
        margin: 0;
      }

      a {
        text-decoration: none;
        color: #0E70DF;
      }

      .shadow-content {
        background: #FFFFFF;
        width: fit-content;
        height: fit-content;
        min-width: 100%;
        ${safeBodyStyle}
      }

      img:not(table img) {
        max-width: 100%;
        height: auto !important;
      }

      ${headStyles.join('\n')}
  `

  const contentDiv = document.createElement('div')
  contentDiv.className = 'shadow-content'
  contentDiv.innerHTML = cleanedHtml

  shadowRoot.replaceChildren(styleEl, contentDiv)
}

function autoScale() {
  if (!shadowRoot || !contentBox.value) return

  const parent = contentBox.value
  const shadowContent = shadowRoot.querySelector('.shadow-content')

  if (!shadowContent) return

  const parentWidth = parent.offsetWidth
  const childWidth = shadowContent.scrollWidth

  if (childWidth === 0) return

  const scale = parentWidth / childWidth

  const hostElement = shadowRoot.host
  hostElement.style.zoom = scale
}

onMounted(() => {
  shadowRoot = container.value.attachShadow({ mode: 'open' })
  updateContent()
  autoScale()
})

watch(() => props.html, () => {
  updateContent()
  autoScale()
})
</script>

<style scoped>
.content-box {
  width: 100%;
  height: 100%;
  overflow: hidden;
  font-family: -apple-system, Inter, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif, "Apple Color Emoji", "Segoe UI Emoji";
}

.content-html {
  width: 100%;
  height: 100%;
}
</style>
