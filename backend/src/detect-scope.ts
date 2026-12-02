// Detection costs a GPU worker and an ffmpeg per camera. Only cameras shown on
// a Pi screen need it; FLASH_DETECT_ALL=1 runs every active camera (old
// behaviour). A camera starts within a minute of getting a slot.
export function wantsDetection(camera: { active: boolean; displaySlot: string | null }, env: NodeJS.ProcessEnv): boolean {
  if (!camera.active) return false
  return env.FLASH_DETECT_ALL === '1' || camera.displaySlot !== null
}
