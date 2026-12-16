declare module '*.png' {
  const dataUrl: string
  export default dataUrl
}

declare module '*.webp' {
  const dataUrl: string
  export default dataUrl
}

declare module '*.module.css' {
  const classes: Record<string, string>
  export default classes
}
