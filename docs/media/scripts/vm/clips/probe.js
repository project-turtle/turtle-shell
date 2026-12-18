// media: wallpaper=f45-01-night.png
// Timing probe: how fast the recorder grabs frames. Not a README clip.
export async function record({R, Main}) {
    await R.start();
    await R.wait(500);
    Main.overview.show();
    await R.wait(1200);
    Main.overview.hide();
    await R.wait(1000);
}
