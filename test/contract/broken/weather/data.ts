export async function load(): Promise<string> {
  const response = await fetch('https://api.example.com/weather');
  return response.text();
}
