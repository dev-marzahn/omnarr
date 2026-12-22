export class FakeVideo extends EventTarget {
  public currentTime = 0;
  public duration = 3600;
  public paused = true;
  public textTracks: TextTrack[] = [];
  public seeking = false;
  public bufferedEnd = 0;
  public loads = 0;
  private source = '';

  public set src(url: string) {
    if (url === this.source) return;
    this.source = url;
    this.paused = true;
  }

  public load() {
    this.loads++;
  }

  public get buffered(): TimeRanges {
    return { length: 1, start: () => 0, end: () => this.bufferedEnd };
  }

  public play() {
    this.paused = false;
    return Promise.resolve();
  }

  public pause() {
    if (this.paused) return;
    this.paused = true;
    this.fire('pause');
  }

  public fire(type: string) {
    this.dispatchEvent(new Event(type));
  }
}
