// Halves of a message catalogue, made by the catalogue-parts plugin (../../catalogue-parts.ts).
declare module '*.json?part=1of2' {
  const part: Readonly<Record<string, string>>;
  export default part;
}
declare module '*.json?part=2of2' {
  const part: Readonly<Record<string, string>>;
  export default part;
}
