const [preview, detail] = document.querySelectorAll('#earth img')

for (const image of [preview, detail]) {
  try {
    await image.decode()
    image.classList.add('decoded')
  } catch {
    // Leave failed images hidden so the river can still load normally.
  }
}
