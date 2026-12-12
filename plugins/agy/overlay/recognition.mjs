// Only a short foreground read is serialized. A slow hook query must never
// occupy that slot, and has no authority to update a subsequent selection.
export function recognitionQueue(inspect, send) {
  let next, running = false, current = 0;
  async function drain() {
    if (running) return;
    running = true;
    try {
      while (next) {
        const event = next;
        next = undefined;
        const {sequence,header,clickedToken,control} = event;
        const channel = {cancelled:()=>current !== sequence};
        const publish = (cardMode, partial = false) => {
          if (!channel.cancelled()) send({sequence, cardMode, partial});
        };
        try {
          const mode = await inspect(header,clickedToken,control,channel);
          if (!channel.finish) publish(mode);
          else {
            const progress = setTimeout(()=>publish(mode,true), 20);
            channel.finish.then(report=>publish(report),()=>publish({...mode,hookState:"unknown"}))
              .finally(()=>clearTimeout(progress));
          }
        } catch { publish({available:false,label:"聊天记录未能读取"}); }
      }
    } finally { running = false; }
  }
  return event => {
    if (event.sequence <= current) return;
    current = event.sequence;
    next = event.kind === "cancel-read" ? undefined : event;
    void drain();
  };
}
