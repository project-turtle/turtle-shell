/* shell-blur-effect.c
 *
 * Copyright 2019 Georges Basile Stavracas Neto <georges.stavracas@gmail.com>
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <http://www.gnu.org/licenses/>.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

#include <mtk/mtk.h>

#include "shell-blur-effect.h"
#include "shell-global.h"

#include "shell-enum-types.h"

/**
 * ShellBlurEffect:
 *
 * Blur effect for actors
 *
 * #ShellBlurEffect is a blur implementation based on Clutter. It also has
 * an optional brightness property.
 *
 * # Modes
 *
 * #ShellBlurEffect can work in @SHELL_BLUR_MODE_BACKGROUND and @SHELL_BLUR_MODE_ACTOR
 * modes. The actor mode blurs the actor itself, and all of its children. The
 * background mode blurs the pixels beneath the actor, but not the actor itself.
 *
 * @SHELL_BLUR_MODE_BACKGROUND can be computationally expensive, since the contents
 * beneath the actor cannot be cached, so beware of the performance implications
 * of using this blur mode.
 *
 * turtle-shell: in @SHELL_BLUR_MODE_BACKGROUND the pixels beneath the actor
 * are kept between frames, and only the part of them the stage repaints is
 * copied again (the rest of the stage view still holds the actor's own
 * previous drawing, which must not be blurred into the new one). When the
 * repainted part doesn't cover the actor, the actor is repainted whole on
 * the next frame, so the blur of what changed reaches all of it. The pixels
 * are read from the stage view itself, also while an ancestor is painted
 * offscreen (e.g. a menu fading in), and the blur fades with the actor's
 * paint opacity. #ShellBlurEffect:corner-radius rounds its corners, and
 * shell_blur_effect_set_arrow() gives it an arrow at the bottom.
 *
 * turtle-shell: when nothing beneath the actor was repainted since the last
 * blur, the last blur is drawn again. Short surfaces (the dock, banners,
 * tooltips) are blurred downscaled too (their rounded corners are drawn at
 * the actor's own resolution). The offscreen textures are freed while the
 * actor is unmapped, the effect disabled or the radius 0.
 *
 * turtle-shell: while the actor moves or scales (a popup opening or closing,
 * the dock sliding, Spotlight sliding in), it shows the part of its last blur
 * that is beneath it now, the blur staying where it was taken (as what it
 * blurred did), instead of what is beneath being copied and blurred again
 * each frame (#ShellBlurEffect:frozen). It is blurred again once it holds
 * still, once it reaches more than half the blur radius past where the last
 * blur was taken, and once that blur is older than %MAX_FREEZE_US. Each blur
 * lines up with the last one, so the switches don't show. A blur is only
 * kept if it holds all of what was beneath the actor (not cut off by the
 * edge of the stage view).
 */

static const gchar *brightness_glsl_declarations =
"uniform float brightness;                                                 \n"
"uniform float corner_radius;                                              \n"
"uniform vec3 arrow;                                                       \n"
"uniform vec2 actor_size;                                                  \n"
"uniform vec4 tex_rect;                                                    \n";

static const gchar *brightness_glsl =
"  cogl_color_out.rgb *= brightness;                                       \n"
"  if (corner_radius > 0.0 || arrow.z > 0.0)                               \n"
"    {                                                                     \n"
"      vec2 half_size = vec2 (actor_size.x, actor_size.y - arrow.z) * 0.5; \n"
"      float r = min (corner_radius, min (half_size.x, half_size.y));      \n"
"      vec2 st = (cogl_tex_coord_in[0].st - tex_rect.xy) / tex_rect.zw;    \n"
"      vec2 pos = st * actor_size;                                         \n"
"      vec2 p = abs (pos - half_size) - (half_size - vec2 (r));            \n"
"      float d = length (max (p, 0.0)) + min (max (p.x, p.y), 0.0) - r;    \n"
"      if (arrow.z > 0.0)                                                  \n"
"        {                                                                 \n"
"          vec2 q = vec2 (abs (pos.x - arrow.x) - arrow.y * 0.5,           \n"
"                         pos.y - half_size.y * 2.0);                      \n"
"          float edge = dot (q, normalize (vec2 (arrow.z, arrow.y * 0.5)));\n"
"          d = min (d, max (edge, -q.y - 1.0));                            \n"
"        }                                                                 \n"
"      cogl_color_out *= clamp (0.5 - d, 0.0, 1.0);                        \n"
"    }                                                                     \n";

/* turtle-shell: the smallest side a downscaled texture may have (upstream
 * 256, which left every short surface, e.g. the dock, at full size) */
#define MIN_DOWNSCALE_SIZE 12.f
#define MAX_RADIUS 12.f

/* turtle-shell: how old a blur a moving actor may show (quick animations;
 * longer motion, e.g. a slow swipe, is blurred again this often) */
#define MAX_FREEZE_US (500 * G_USEC_PER_SEC / 1000)

typedef enum
{
  ACTOR_PAINTED = 1 << 0,
  BLUR_APPLIED = 1 << 1,
} CacheFlags;

typedef struct
{
  CoglFramebuffer *framebuffer;
  CoglPipeline *pipeline;
  CoglTexture *texture;
} FramebufferData;

struct _ShellBlurEffect
{
  ClutterEffect parent_instance;

  ClutterActor *actor;

  unsigned int tex_width;
  unsigned int tex_height;

  /* The cached contents */
  FramebufferData actor_fb;
  CacheFlags cache_flags;

  FramebufferData background_fb;
  FramebufferData brightness_fb;
  int brightness_uniform;

  ShellBlurMode mode;
  float downscale_factor;
  float brightness;
  int radius;

  /* turtle-shell */
  float corner_radius;
  float arrow[3]; /* middle, width, height */
  float paint_radius;
  int corner_radius_uniform;
  int arrow_uniform;
  int actor_size_uniform;
  int tex_rect_uniform;

  /* turtle-shell: what background_fb holds (BACKGROUND mode): the pixels
   * of this rectangle of this framebuffer, if valid. The pointers are only
   * compared. */
  gboolean background_valid;
  CoglFramebuffer *background_source;
  MtkRectangle background_rect;
  guint redraw_idle_id;
  gulong mapped_id;

  /* turtle-shell: a moving actor showing its last blur (BACKGROUND mode).
   * paint_rect: where the actor was at its last paint (framebuffer
   * pixels). blur_reusable: the last blur holds all of what was beneath
   * blur_rect of blur_source (the pointer is only compared), as of
   * blur_time_us. following: the last paint showed it. */
  gboolean has_paint_rect;
  MtkRectangle paint_rect;
  unsigned int still_paints;
  gboolean blur_reusable;
  MtkRectangle blur_rect;
  CoglFramebuffer *blur_source;
  int64_t blur_time_us;
  gboolean following;
  gboolean frozen;
};

G_DEFINE_TYPE (ShellBlurEffect, shell_blur_effect, CLUTTER_TYPE_EFFECT)

enum {
  PROP_0,
  PROP_RADIUS,
  PROP_BRIGHTNESS,
  PROP_MODE,
  PROP_CORNER_RADIUS,
  PROP_FROZEN,
  N_PROPS
};

static GParamSpec *properties [N_PROPS] = { NULL, };

static CoglPipeline*
create_base_pipeline (void)
{
  static CoglPipeline *base_pipeline = NULL;

  if (G_UNLIKELY (base_pipeline == NULL))
    {
      ShellGlobal *global = shell_global_get ();
      ClutterStage *stage = shell_global_get_stage (global);
      ClutterContext *clutter_context =
        clutter_actor_get_context (CLUTTER_ACTOR (stage));
      ClutterBackend *backend =
        clutter_context_get_backend (clutter_context);
      CoglContext *ctx = clutter_backend_get_cogl_context (backend);

      base_pipeline = cogl_pipeline_new (ctx);
      cogl_pipeline_set_layer_null_texture (base_pipeline, 0);
      cogl_pipeline_set_layer_filters (base_pipeline,
                                       0,
                                       COGL_PIPELINE_FILTER_LINEAR,
                                       COGL_PIPELINE_FILTER_LINEAR);
      cogl_pipeline_set_layer_wrap_mode (base_pipeline,
                                         0,
                                         COGL_PIPELINE_WRAP_MODE_CLAMP_TO_EDGE);
    }

  return cogl_pipeline_copy (base_pipeline);
}

static CoglPipeline*
create_brightness_pipeline (void)
{
  static CoglPipeline *brightness_pipeline = NULL;

  if (G_UNLIKELY (brightness_pipeline == NULL))
    {
      CoglSnippet *snippet;

      brightness_pipeline = create_base_pipeline ();

      snippet = cogl_snippet_new (COGL_SNIPPET_HOOK_FRAGMENT,
                                  brightness_glsl_declarations,
                                  brightness_glsl);
      cogl_pipeline_add_snippet (brightness_pipeline, snippet);
      g_object_unref (snippet);
    }

  return cogl_pipeline_copy (brightness_pipeline);
}


static void
update_brightness (ShellBlurEffect *self,
                   uint8_t          paint_opacity)
{
  CoglColor color;

  cogl_color_init_from_4f (&color,
                           paint_opacity / 255.0, paint_opacity / 255.0,
                           paint_opacity / 255.0, paint_opacity / 255.0);
  cogl_pipeline_set_color (self->brightness_fb.pipeline, &color);

  if (self->brightness_uniform > -1)
    {
      cogl_pipeline_set_uniform_1f (self->brightness_fb.pipeline,
                                    self->brightness_uniform,
                                    self->brightness);
    }

  /* turtle-shell: the rounded corners */
  if (self->corner_radius_uniform > -1)
    {
      cogl_pipeline_set_uniform_1f (self->brightness_fb.pipeline,
                                    self->corner_radius_uniform,
                                    self->corner_radius);
    }

  if (self->arrow_uniform > -1)
    {
      cogl_pipeline_set_uniform_float (self->brightness_fb.pipeline,
                                       self->arrow_uniform,
                                       3, 1, self->arrow);
    }

  if (self->actor_size_uniform > -1 && self->actor)
    {
      float size[2];

      clutter_actor_get_size (self->actor, &size[0], &size[1]);
      cogl_pipeline_set_uniform_float (self->brightness_fb.pipeline,
                                       self->actor_size_uniform,
                                       2, 1, size);
    }

  /* The texture fills the actor (else set_tex_rect ()) */
  if (self->tex_rect_uniform > -1)
    {
      float tex_rect[4] = { 0.f, 0.f, 1.f, 1.f };

      cogl_pipeline_set_uniform_float (self->brightness_fb.pipeline,
                                       self->tex_rect_uniform,
                                       4, 1, tex_rect);
    }
}

static void
setup_projection_matrix (CoglFramebuffer *framebuffer,
                         float            width,
                         float            height)
{
  graphene_matrix_t projection;

  graphene_matrix_init_translate (&projection,
                                  &GRAPHENE_POINT3D_INIT (-width / 2.0,
                                                          -height / 2.0,
                                                          0.f));
  graphene_matrix_scale (&projection, 2.0 / width, -2.0 / height, 1.f);

  cogl_framebuffer_set_projection_matrix (framebuffer, &projection);
}

static gboolean
update_fbo (FramebufferData *data,
            unsigned int     width,
            unsigned int     height,
            float            downscale_factor)
{
  ShellGlobal *global = shell_global_get ();
  ClutterStage *stage = shell_global_get_stage (global);
  ClutterContext *clutter_context =
    clutter_actor_get_context (CLUTTER_ACTOR (stage));
  ClutterBackend *backend =
    clutter_context_get_backend (clutter_context);
  CoglContext *ctx = clutter_backend_get_cogl_context (backend);
  g_autoptr (GError) error = NULL;

  g_clear_object (&data->texture);
  g_clear_object (&data->framebuffer);

  float new_width = MAX (1.f, floorf (width / downscale_factor));
  float new_height = MAX (1.f, floorf (height / downscale_factor));

  data->texture = cogl_texture_2d_new_with_size (ctx, new_width, new_height);
  if (!data->texture)
    return FALSE;

  cogl_pipeline_set_layer_texture (data->pipeline, 0, data->texture);

  data->framebuffer =
    COGL_FRAMEBUFFER (cogl_offscreen_new_with_texture (data->texture));
  if (!data->framebuffer)
    {
      g_warning ("%s: Unable to create an Offscreen buffer", G_STRLOC);
      return FALSE;
    }

  /* turtle-shell: it's allocated when first used, which crashes if it can't
   * be: a surface may be wider than the largest texture (e.g. a menu with a
   * very long label). It's painted without blur then. */
  if (!cogl_framebuffer_allocate (data->framebuffer, &error))
    {
      g_debug ("Can't allocate a %.0fx%.0f blur texture: %s",
               new_width, new_height, error->message);
      cogl_pipeline_set_layer_null_texture (data->pipeline, 0);
      g_clear_object (&data->framebuffer);
      g_clear_object (&data->texture);
      return FALSE;
    }

  setup_projection_matrix (data->framebuffer, new_width, new_height);

  return TRUE;
}

static gboolean
update_actor_fbo (ShellBlurEffect *self,
                  unsigned int     width,
                  unsigned int     height,
                  float            downscale_factor)
{
  if (self->tex_width == width &&
      self->tex_height == height &&
      self->downscale_factor == downscale_factor &&
      self->actor_fb.framebuffer)
    {
      return TRUE;
    }

  self->cache_flags &= ~ACTOR_PAINTED;

  return update_fbo (&self->actor_fb, width, height, downscale_factor);
}

static gboolean
update_brightness_fbo (ShellBlurEffect *self,
                       unsigned int     width,
                       unsigned int     height,
                       float            downscale_factor)
{
  if (self->tex_width == width &&
      self->tex_height == height &&
      self->downscale_factor == downscale_factor &&
      self->brightness_fb.framebuffer)
    {
      return TRUE;
    }

  /* turtle-shell: a new texture holds no blur yet */
  self->cache_flags &= ~BLUR_APPLIED;

  return update_fbo (&self->brightness_fb,
                     width, height,
                     downscale_factor);
}

static gboolean
update_background_fbo (ShellBlurEffect *self,
                       unsigned int     width,
                       unsigned int     height)
{
  if (self->tex_width == width &&
      self->tex_height == height &&
      self->background_fb.framebuffer)
    {
      return TRUE;
    }

  /* turtle-shell: a new texture holds nothing yet */
  self->background_valid = FALSE;

  if (!update_fbo (&self->background_fb, width, height, 1.0))
    return FALSE;

  cogl_framebuffer_clear4f (self->background_fb.framebuffer,
                            COGL_BUFFER_BIT_COLOR, 0.f, 0.f, 0.f, 0.f);
  return TRUE;
}

static void
clear_framebuffer_data (FramebufferData *fb_data)
{
  /* turtle-shell: the pipeline mustn't keep the texture alive */
  if (fb_data->pipeline)
    cogl_pipeline_set_layer_null_texture (fb_data->pipeline, 0);

  g_clear_object (&fb_data->texture);
  g_clear_object (&fb_data->framebuffer);
}

/* turtle-shell: free all offscreen textures (unmapped, disabled, radius 0);
 * the next paint makes them again. */
static void
clear_framebuffers (ShellBlurEffect *self)
{
  g_clear_handle_id (&self->redraw_idle_id, g_source_remove);

  clear_framebuffer_data (&self->actor_fb);
  clear_framebuffer_data (&self->background_fb);
  clear_framebuffer_data (&self->brightness_fb);

  self->tex_width = 0;
  self->tex_height = 0;
  self->downscale_factor = 0.f;
  self->paint_radius = 0.f;
  self->cache_flags = 0;
  self->background_valid = FALSE;
  self->background_source = NULL;

  self->has_paint_rect = FALSE;
  self->blur_reusable = FALSE;
  self->blur_source = NULL;
  self->following = FALSE;
  self->frozen = FALSE;
}

static void
on_mapped_changed (ClutterActor    *actor,
                   GParamSpec      *pspec,
                   ShellBlurEffect *self)
{
  if (!clutter_actor_is_mapped (actor))
    clear_framebuffers (self);
}

static float
calculate_downscale_factor (float width,
                            float height,
                            float radius)
{
  float downscale_factor = 1.0;
  float scaled_width = width;
  float scaled_height = height;
  float scaled_radius = radius;

  /* This is the algorithm used by Firefox; keep downscaling until either the
   * blur radius is lower than the threshold, or the downscaled texture is too
   * small.
   */
  while (scaled_radius > MAX_RADIUS &&
         scaled_width / 2.f >= MIN_DOWNSCALE_SIZE &&
         scaled_height / 2.f >= MIN_DOWNSCALE_SIZE)
    {
      downscale_factor *= 2.f;

      scaled_width = width / downscale_factor;
      scaled_height = height / downscale_factor;
      scaled_radius = radius / downscale_factor;
    }

  return downscale_factor;
}

static void
shell_blur_effect_set_actor (ClutterActorMeta *meta,
                             ClutterActor     *actor)
{
  ShellBlurEffect *self = SHELL_BLUR_EFFECT (meta);
  ClutterActorMetaClass *meta_class;

  /* turtle-shell: the previous actor is still alive here (also when it is
   * being destroyed) */
  g_clear_signal_handler (&self->mapped_id, self->actor);

  meta_class = CLUTTER_ACTOR_META_CLASS (shell_blur_effect_parent_class);
  meta_class->set_actor (meta, actor);

  /* clear out the previous state */
  clear_framebuffers (self);

  /* we keep a back pointer here, to avoid going through the ActorMeta */
  self->actor = clutter_actor_meta_get_actor (meta);

  if (self->actor)
    {
      self->mapped_id = g_signal_connect (self->actor, "notify::mapped",
                                          G_CALLBACK (on_mapped_changed),
                                          self);
    }
}

static void
shell_blur_effect_set_enabled (ClutterActorMeta *meta,
                               gboolean          enabled)
{
  ShellBlurEffect *self = SHELL_BLUR_EFFECT (meta);
  ClutterActorMetaClass *meta_class;

  meta_class = CLUTTER_ACTOR_META_CLASS (shell_blur_effect_parent_class);
  meta_class->set_enabled (meta, enabled);

  /* turtle-shell */
  if (!enabled)
    clear_framebuffers (self);
}

static void
update_actor_box (ShellBlurEffect     *self,
                  ClutterPaintContext *paint_context,
                  ClutterActorBox     *source_actor_box)
{
  ClutterStageView *stage_view;
  float box_scale_factor = 1.0f;
  float origin_x, origin_y;
  float width, height;

  switch (self->mode)
    {
    case SHELL_BLUR_MODE_ACTOR:
      clutter_actor_get_allocation_box (self->actor, source_actor_box);
      break;

    case SHELL_BLUR_MODE_BACKGROUND:
      stage_view = clutter_paint_context_get_stage_view (paint_context);

      clutter_actor_get_transformed_position (self->actor, &origin_x, &origin_y);
      clutter_actor_get_transformed_size (self->actor, &width, &height);

      if (stage_view)
        {
          MtkRectangle stage_view_layout;

          box_scale_factor = clutter_stage_view_get_scale (stage_view);
          clutter_stage_view_get_layout (stage_view, &stage_view_layout);

          origin_x -= stage_view_layout.x;
          origin_y -= stage_view_layout.y;
        }
      else
        {
          /* If we're drawing off stage, just assume scale = 1, this won't work
           * with stage-view scaling though.
           */
        }

      clutter_actor_box_set_origin (source_actor_box, origin_x, origin_y);
      clutter_actor_box_set_size (source_actor_box, width, height);

      clutter_actor_box_scale (source_actor_box, box_scale_factor);
      break;
    }

  clutter_actor_box_clamp_to_pixel (source_actor_box);
}

static void
add_blurred_pipeline (ShellBlurEffect  *self,
                      ClutterPaintNode *node,
                      uint8_t           paint_opacity)
{
  g_autoptr (ClutterPaintNode) pipeline_node = NULL;
  float width, height;

  /* Use the untransformed actor size here, since the framebuffer itself already
   * has the actor transform matrix applied.
   */
  clutter_actor_get_size (self->actor, &width, &height);

  update_brightness (self, paint_opacity);

  pipeline_node = clutter_pipeline_node_new (self->brightness_fb.pipeline);
  clutter_paint_node_set_static_name (pipeline_node, "ShellBlurEffect (final)");
  clutter_paint_node_add_child (node, pipeline_node);

  clutter_paint_node_add_rectangle (pipeline_node,
                                    &(ClutterActorBox) {
                                      0.f, 0.f,
                                      width,
                                      height,
                                    });
}

static ClutterPaintNode *
create_blur_nodes (ShellBlurEffect  *self,
                   ClutterPaintNode *node,
                   uint8_t           paint_opacity)
{
  g_autoptr (ClutterPaintNode) brightness_node = NULL;
  g_autoptr (ClutterPaintNode) blur_node = NULL;
  float width;
  float height;

  clutter_actor_get_size (self->actor, &width, &height);

  update_brightness (self, paint_opacity);
  brightness_node = clutter_layer_node_new_to_framebuffer (self->brightness_fb.framebuffer,
                                                           self->brightness_fb.pipeline);
  clutter_paint_node_set_static_name (brightness_node, "ShellBlurEffect (brightness)");
  clutter_paint_node_add_child (node, brightness_node);
  clutter_paint_node_add_rectangle (brightness_node,
                                    &(ClutterActorBox) {
                                      0.f, 0.f,
                                      width, height,
                                    });

  /* turtle-shell: the size of the (downscaled) texture itself */
  blur_node = clutter_blur_node_new (cogl_texture_get_width (self->brightness_fb.texture),
                                     cogl_texture_get_height (self->brightness_fb.texture),
                                     self->paint_radius / self->downscale_factor);
  clutter_paint_node_set_static_name (blur_node, "ShellBlurEffect (blur)");
  clutter_paint_node_add_child (brightness_node, blur_node);
  clutter_paint_node_add_rectangle (blur_node,
                                    &(ClutterActorBox) {
                                      0.f, 0.f,
                                      cogl_texture_get_width (self->brightness_fb.texture),
                                      cogl_texture_get_height (self->brightness_fb.texture),
                                    });

  self->cache_flags |= BLUR_APPLIED;

  return g_steal_pointer (&blur_node);
}

/* turtle-shell: repaint the whole actor on the next frame (not from inside
 * this paint). */
static gboolean
redraw_idle_cb (gpointer user_data)
{
  ShellBlurEffect *self = SHELL_BLUR_EFFECT (user_data);

  self->redraw_idle_id = 0;

  if (self->actor)
    clutter_actor_queue_redraw (self->actor);

  return G_SOURCE_REMOVE;
}

static void
queue_redraw_later (ShellBlurEffect *self)
{
  if (self->redraw_idle_id)
    return;

  self->redraw_idle_id =
    g_idle_add_full (G_PRIORITY_HIGH, redraw_idle_cb,
                     g_object_ref (self), g_object_unref);
}

/* turtle-shell: the part of the stage view's framebuffer that this paint
 * repaints, within @capture (framebuffer pixels). The redraw clip is in
 * stage coordinates, grown to whole logical pixels: at fractional scales its
 * edges can reach pixels that still hold an older frame, so edges inside
 * @capture step in by a logical pixel there. */
static MtkRegion *
get_repainted_region (const MtkRegion    *redraw_clip,
                      ClutterStageView   *view,
                      const MtkRectangle *capture)
{
  MtkRegion *region = mtk_region_create ();
  MtkRectangle layout;
  float scale;
  int inset;
  int i;

  clutter_stage_view_get_layout (view, &layout);
  scale = clutter_stage_view_get_scale (view);
  inset = scale == floorf (scale) ? 0 : 1;

  for (i = 0; i < mtk_region_num_rectangles (redraw_clip); i++)
    {
      MtkRectangle rect = mtk_region_get_rectangle (redraw_clip, i);
      int x1, y1, x2, y2;

      x1 = (int) floorf ((rect.x - layout.x) * scale);
      if (x1 > capture->x)
        x1 = (int) ceilf ((rect.x + inset - layout.x) * scale);
      y1 = (int) floorf ((rect.y - layout.y) * scale);
      if (y1 > capture->y)
        y1 = (int) ceilf ((rect.y + inset - layout.y) * scale);
      x2 = (int) ceilf ((rect.x + rect.width - layout.x) * scale);
      if (x2 < capture->x + capture->width)
        x2 = (int) floorf ((rect.x + rect.width - inset - layout.x) * scale);
      y2 = (int) ceilf ((rect.y + rect.height - layout.y) * scale);
      if (y2 < capture->y + capture->height)
        y2 = (int) floorf ((rect.y + rect.height - inset - layout.y) * scale);

      x1 = MAX (x1, capture->x);
      y1 = MAX (y1, capture->y);
      x2 = MIN (x2, capture->x + capture->width);
      y2 = MIN (y2, capture->y + capture->height);

      if (x2 > x1 && y2 > y1)
        {
          mtk_region_union_rectangle (region,
                                      &MTK_RECTANGLE_INIT (x1, y1,
                                                           x2 - x1, y2 - y1));
        }
    }

  return region;
}

static void
blit_background (ShellBlurEffect *self,
                 CoglFramebuffer *src,
                 int              src_x,
                 int              src_y,
                 int              width,
                 int              height)
{
  g_autoptr (GError) error = NULL;

  if (!cogl_framebuffer_blit (src,
                              self->background_fb.framebuffer,
                              src_x, src_y,
                              src_x - self->background_rect.x,
                              src_y - self->background_rect.y,
                              width, height,
                              &error))
    g_warning ("ShellBlurEffect: Failed to copy the background: %s",
               error->message);
}

/* turtle-shell: brings background_fb up to date with what is beneath the
 * actor. Returns TRUE if it holds the same pixels as at the last paint
 * (nothing beneath the actor was repainted since). */
static gboolean
update_background (ShellBlurEffect     *self,
                   ClutterPaintContext *paint_context,
                   ClutterActorBox     *source_actor_box)
{
  g_autoptr (MtkRegion) repainted = NULL;
  g_autoptr (MtkRegion) uncovered = NULL;
  const MtkRegion *redraw_clip;
  ClutterStageView *view;
  CoglFramebuffer *src;
  MtkRectangle rect, capture;
  gboolean same_place;
  gboolean covered;
  int i;

  /* turtle-shell: copy what is beneath the actor from the framebuffer the
   * stage is painted to (also when an ancestor is painted offscreen, where
   * the current framebuffer holds none of it), keeping what didn't change
   * since the last paint. */
  view = clutter_paint_context_get_stage_view (paint_context);
  if (view)
    src = clutter_stage_view_get_framebuffer (view);
  else
    src = clutter_paint_context_get_framebuffer (paint_context);
  redraw_clip = clutter_paint_context_get_redraw_clip (paint_context);

  rect = (MtkRectangle) {
    .x = (int) source_actor_box->x1,
    .y = (int) source_actor_box->y1,
    .width = self->tex_width,
    .height = self->tex_height,
  };

  capture.x = MAX (rect.x, 0);
  capture.y = MAX (rect.y, 0);
  capture.width = MIN (rect.x + rect.width,
                       cogl_framebuffer_get_width (src)) - capture.x;
  capture.height = MIN (rect.y + rect.height,
                        cogl_framebuffer_get_height (src)) - capture.y;

  same_place = self->background_valid &&
               self->background_source == src &&
               mtk_rectangle_equal (&self->background_rect, &rect) &&
               !clutter_actor_is_in_clone_paint (self->actor);

  self->background_source = src;
  self->background_rect = rect;

  if (capture.width > 0 && capture.height > 0)
    {
      if (view && redraw_clip)
        repainted = get_repainted_region (redraw_clip, view, &capture);
      else
        repainted = mtk_region_create_rectangle (&capture);

      uncovered = mtk_region_create_rectangle (&capture);
      mtk_region_subtract (uncovered, repainted);
      covered = mtk_region_is_empty (uncovered);

      if (!same_place)
        {
          /* Outside the repainted part this copies the actor's own last
           * drawing, until the actor is repainted whole. */
          blit_background (self, src, capture.x, capture.y,
                           capture.width, capture.height);
          self->background_valid = covered;
          if (!covered)
            queue_redraw_later (self);
        }
      else
        {
          /* Outside the repainted part the copy still holds what is
           * beneath (it didn't change). Repainting the actor whole here
           * too would never end for two blurred actors whose redraws
           * reach into each other (Edit Mode's palette and quick
           * settings): each one's whole repaint is the other's partial
           * one. */
          for (i = 0; i < mtk_region_num_rectangles (repainted); i++)
            {
              MtkRectangle r = mtk_region_get_rectangle (repainted, i);

              blit_background (self, src, r.x, r.y, r.width, r.height);
            }
        }
    }

  /* turtle-shell: whether this blur may move with the actor
   * (follow_motion ()) */
  self->blur_reusable = self->background_valid &&
                        !clutter_actor_is_in_clone_paint (self->actor) &&
                        mtk_rectangle_equal (&capture, &rect);
  self->blur_rect = rect;
  self->blur_source = src;
  self->blur_time_us = g_get_monotonic_time ();

  return same_place && repainted && mtk_region_is_empty (repainted);
}

/* turtle-shell: whether to show the part of the last blur beneath the
 * actor (add_frozen_pipeline ()) instead of blurring what is beneath it now:
 * while it moves (it is somewhere else than at its last paint), as long as
 * that blur is recent and the actor reaches at most half the blur radius
 * past it. Else it is blurred again, lining up with the last blur. Once it
 * holds still it is blurred again too (each frozen paint queues a redraw). */
static gboolean
follow_motion (ShellBlurEffect     *self,
               ClutterPaintContext *paint_context,
               ClutterActorBox     *source_actor_box)
{
  ClutterStageView *view;
  CoglFramebuffer *src;
  MtkRectangle rect;
  gboolean moved;
  int x1, y1, x2, y2;
  int overflow;

  rect = (MtkRectangle) {
    .x = (int) source_actor_box->x1,
    .y = (int) source_actor_box->y1,
    .width = (int) clutter_actor_box_get_width (source_actor_box),
    .height = (int) clutter_actor_box_get_height (source_actor_box),
  };

  moved = self->has_paint_rect && !mtk_rectangle_equal (&rect, &self->paint_rect);
  self->has_paint_rect = TRUE;
  self->paint_rect = rect;

  /* Slow or easing out, an actor can stay on the same pixels for a frame
   * while still moving: it holds still once painted twice in one place. */
  if (moved)
    self->still_paints = 0;
  else
    self->still_paints++;

  self->following = (moved || (self->following && self->still_paints < 2)) &&
                    (self->cache_flags & BLUR_APPLIED) &&
                    self->blur_reusable &&
                    g_get_monotonic_time () - self->blur_time_us <= MAX_FREEZE_US;
  if (!self->following)
    return FALSE;

  view = clutter_paint_context_get_stage_view (paint_context);
  src = clutter_stage_view_get_framebuffer (view);

  /* How far the visible part of the actor reaches past the last blur
   * (beyond, the blur's edge stretches). */
  x1 = MAX (rect.x, 0);
  y1 = MAX (rect.y, 0);
  x2 = MIN (rect.x + rect.width, cogl_framebuffer_get_width (src));
  y2 = MIN (rect.y + rect.height, cogl_framebuffer_get_height (src));
  overflow = MAX (MAX (self->blur_rect.x - x1, self->blur_rect.y - y1),
                  MAX (x2 - (self->blur_rect.x + self->blur_rect.width),
                       y2 - (self->blur_rect.y + self->blur_rect.height)));

  self->following = src == self->blur_source &&
                    overflow <= self->paint_radius / 2.f;
  return self->following;
}

/* turtle-shell: the part of the last blur beneath the actor, which is at
 * @source_actor_box (framebuffer pixels) */
static void
add_frozen_pipeline (ShellBlurEffect  *self,
                     ClutterPaintNode *node,
                     uint8_t           paint_opacity,
                     ClutterActorBox  *source_actor_box)
{
  g_autoptr (ClutterPaintNode) pipeline_node = NULL;
  const MtkRectangle *b = &self->blur_rect;
  float tx1, ty1, tx2, ty2;
  float width, height;

  clutter_actor_get_size (self->actor, &width, &height);

  tx1 = (source_actor_box->x1 - b->x) / b->width;
  ty1 = (source_actor_box->y1 - b->y) / b->height;
  tx2 = (source_actor_box->x2 - b->x) / b->width;
  ty2 = (source_actor_box->y2 - b->y) / b->height;

  update_brightness (self, paint_opacity);

  /* The rounded corners are the actor's, not the texture's */
  if (self->tex_rect_uniform > -1)
    {
      float tex_rect[4] = { tx1, ty1, tx2 - tx1, ty2 - ty1 };

      cogl_pipeline_set_uniform_float (self->brightness_fb.pipeline,
                                       self->tex_rect_uniform,
                                       4, 1, tex_rect);
    }

  pipeline_node = clutter_pipeline_node_new (self->brightness_fb.pipeline);
  clutter_paint_node_set_static_name (pipeline_node, "ShellBlurEffect (frozen)");
  clutter_paint_node_add_child (node, pipeline_node);

  clutter_paint_node_add_texture_rectangle (pipeline_node,
                                            &(ClutterActorBox) {
                                              0.f, 0.f, width, height,
                                            },
                                            tx1, ty1, tx2, ty2);
}

static void
add_background_node (ShellBlurEffect  *self,
                     ClutterPaintNode *node)
{
  g_autoptr (ClutterPaintNode) background_node = NULL;

  /* Background node, downscaled to the whole blur texture */
  background_node = clutter_pipeline_node_new (self->background_fb.pipeline);
  clutter_paint_node_set_static_name (background_node, "ShellBlurEffect (background)");
  clutter_paint_node_add_child (node, background_node);
  clutter_paint_node_add_rectangle (background_node,
                                    &(ClutterActorBox) {
                                      0.f, 0.f,
                                      cogl_texture_get_width (self->brightness_fb.texture),
                                      cogl_texture_get_height (self->brightness_fb.texture),
                                    });
}

static gboolean
update_framebuffers (ShellBlurEffect     *self,
                     ClutterPaintContext *paint_context,
                     ClutterActorBox     *source_actor_box)
{
  gboolean updated = FALSE;
  float downscale_factor;
  float height = -1;
  float width = -1;

  clutter_actor_box_get_size (source_actor_box, &width, &height);

  /* turtle-shell: nothing to blur (and no texture of no pixels) */
  if (width < 1.f || height < 1.f)
    return FALSE;

  downscale_factor = calculate_downscale_factor (width, height, self->paint_radius);

  updated = update_brightness_fbo (self, width, height, downscale_factor);

  /* turtle-shell: each mode allocates only the texture it paints from */
  switch (self->mode)
    {
    case SHELL_BLUR_MODE_ACTOR:
      updated = updated && update_actor_fbo (self, width, height, downscale_factor);
      break;

    case SHELL_BLUR_MODE_BACKGROUND:
      updated = updated && update_background_fbo (self, width, height);
      break;
    }

  self->tex_width = width;
  self->tex_height = height;
  self->downscale_factor = downscale_factor;

  return updated;
}

static void
add_actor_node (ShellBlurEffect  *self,
                ClutterPaintNode *node,
                int               opacity)
{
  g_autoptr (ClutterPaintNode) actor_node = NULL;

  actor_node = clutter_actor_node_new (self->actor, opacity);
  clutter_paint_node_add_child (node, actor_node);
}

static void
paint_actor_offscreen (ShellBlurEffect         *self,
                       ClutterPaintNode        *node,
                       ClutterEffectPaintFlags  flags)
{
  gboolean actor_dirty;
  float texture_width, texture_height;

  actor_dirty = (flags & CLUTTER_EFFECT_PAINT_ACTOR_DIRTY) != 0;

  /* turtle-shell: the size of the (downscaled) texture itself */
  texture_width = cogl_texture_get_width (self->actor_fb.texture);
  texture_height = cogl_texture_get_height (self->actor_fb.texture);

  /* The actor offscreen framebuffer is updated already */
  if (actor_dirty || !(self->cache_flags & ACTOR_PAINTED))
    {
      g_autoptr (ClutterPaintNode) transform_node = NULL;
      g_autoptr (ClutterPaintNode) layer_node = NULL;
      graphene_matrix_t transform;

      /* Layer node */
      layer_node = clutter_layer_node_new_to_framebuffer (self->actor_fb.framebuffer,
                                                          self->actor_fb.pipeline);
      clutter_paint_node_set_static_name (layer_node, "ShellBlurEffect (actor offscreen)");
      clutter_paint_node_add_child (node, layer_node);
      clutter_paint_node_add_rectangle (layer_node,
                                        &(ClutterActorBox) {
                                          0.f, 0.f,
                                          texture_width,
                                          texture_height,
                                        });

      /* Transform node: the actor fills the texture */
      graphene_matrix_init_scale (&transform,
                                  texture_width / self->tex_width,
                                  texture_height / self->tex_height,
                                  1.f);
      transform_node = clutter_transform_node_new (&transform);
      clutter_paint_node_set_static_name (transform_node, "ShellBlurEffect (downscale)");
      clutter_paint_node_add_child (layer_node, transform_node);

      /* Actor node */
      add_actor_node (self, transform_node, 255);

      self->cache_flags |= ACTOR_PAINTED;
    }
  else
    {
      g_autoptr (ClutterPaintNode) pipeline_node = NULL;

      pipeline_node = clutter_pipeline_node_new (self->actor_fb.pipeline);
      clutter_paint_node_set_static_name (pipeline_node,
                                          "ShellBlurEffect (actor texture)");
      clutter_paint_node_add_child (node, pipeline_node);
      clutter_paint_node_add_rectangle (pipeline_node,
                                        &(ClutterActorBox) {
                                          0.f, 0.f,
                                          texture_width,
                                          texture_height,
                                        });
    }
}

static gboolean
needs_repaint (ShellBlurEffect         *self,
               ClutterEffectPaintFlags  flags)
{
  gboolean actor_cached;
  gboolean blur_cached;
  gboolean actor_dirty;

  actor_dirty = (flags & CLUTTER_EFFECT_PAINT_ACTOR_DIRTY) != 0;
  blur_cached = (self->cache_flags & BLUR_APPLIED) != 0;
  actor_cached = (self->cache_flags & ACTOR_PAINTED) != 0;

  switch (self->mode)
    {
    case SHELL_BLUR_MODE_ACTOR:
      return actor_dirty || !blur_cached || !actor_cached;

    case SHELL_BLUR_MODE_BACKGROUND:
      return TRUE;
    }

  return TRUE;
}

static void
shell_blur_effect_paint_node (ClutterEffect           *effect,
                              ClutterPaintNode        *node,
                              ClutterPaintContext     *paint_context,
                              ClutterEffectPaintFlags  flags)
{
  ShellBlurEffect *self = SHELL_BLUR_EFFECT (effect);
  uint8_t paint_opacity;

  g_assert (self->actor != NULL);

  if (self->radius > 0)
    {
      g_autoptr (ClutterPaintNode) blur_node = NULL;

      switch (self->mode)
        {
        case SHELL_BLUR_MODE_ACTOR:
          paint_opacity = clutter_actor_get_paint_opacity (self->actor);
          break;

        case SHELL_BLUR_MODE_BACKGROUND:
          /* turtle-shell: fade with the actor (painted offscreen, an
           * ancestor fading paints it opaque) */
          paint_opacity = clutter_actor_get_paint_opacity (self->actor);
          break;

        default:
          g_assert_not_reached();
          break;
        }

      float paint_radius;

      /* turtle-shell: the background is blurred in framebuffer pixels;
       * keep the radius in stage pixels on scaled stage views. */
      paint_radius = self->radius;
      if (self->mode == SHELL_BLUR_MODE_BACKGROUND &&
          clutter_paint_context_get_stage_view (paint_context))
        {
          paint_radius *=
            clutter_stage_view_get_scale (clutter_paint_context_get_stage_view (paint_context));
        }

      /* turtle-shell: e.g. moved to a monitor of another scale */
      if (paint_radius != self->paint_radius)
        {
          self->paint_radius = paint_radius;
          self->cache_flags &= ~BLUR_APPLIED;
        }

      if (needs_repaint (self, flags))
        {
          ClutterActorBox source_actor_box;

          update_actor_box (self, paint_context, &source_actor_box);

          /* turtle-shell: moving, the actor shows its last blur. Only on
           * stage views: a clone paints it elsewhere, a screenshot
           * offscreen; blur it there, and leave the actor's motion alone. */
          if (self->mode == SHELL_BLUR_MODE_BACKGROUND &&
              clutter_paint_context_get_stage_view (paint_context) &&
              !clutter_actor_is_in_clone_paint (self->actor))
            {
              self->frozen = follow_motion (self, paint_context,
                                            &source_actor_box);
              if (self->frozen)
                {
                  /* What is beneath where it was blurred may change
                   * meanwhile: copy all of it again, once still. */
                  self->background_valid = FALSE;
                  add_frozen_pipeline (self, node, paint_opacity,
                                       &source_actor_box);
                  add_actor_node (self, node, -1);
                  queue_redraw_later (self);
                  return;
                }
            }

          /* Failing to create or update the offscreen framebuffers prevents
           * the entire effect to be applied.
           */
          if (!update_framebuffers (self, paint_context, &source_actor_box))
            {
              self->cache_flags &= ~BLUR_APPLIED;
              goto fail;
            }

          switch (self->mode)
            {
            case SHELL_BLUR_MODE_ACTOR:
              blur_node = create_blur_nodes (self, node, paint_opacity);
              paint_actor_offscreen (self, blur_node, flags);
              break;

            case SHELL_BLUR_MODE_BACKGROUND:
              /* turtle-shell: nothing beneath changed, the last blur
               * still holds */
              if (update_background (self, paint_context, &source_actor_box) &&
                  (self->cache_flags & BLUR_APPLIED))
                {
                  add_blurred_pipeline (self, node, paint_opacity);
                }
              else
                {
                  blur_node = create_blur_nodes (self, node, paint_opacity);
                  add_background_node (self, blur_node);
                }
              break;
            }
        }
      else
        {
          /* Use the cached pipeline if no repaint is needed */
          add_blurred_pipeline (self, node, paint_opacity);
        }

      /* Background blur needs to paint the actor after painting the blurred
       * background.
       */
      switch (self->mode)
        {
        case SHELL_BLUR_MODE_ACTOR:
          break;

        case SHELL_BLUR_MODE_BACKGROUND:
          add_actor_node (self, node, -1);
          break;
        }

      return;
    }

fail:
  /* When no blur is applied, or the offscreen framebuffers
   * couldn't be created, fallback to simply painting the actor.
   */
  add_actor_node (self, node, -1);
}

static void
shell_blur_effect_dispose (GObject *object)
{
  ShellBlurEffect *self = (ShellBlurEffect *)object;

  /* turtle-shell: normally gone already (set_actor (NULL)) */
  g_clear_signal_handler (&self->mapped_id, self->actor);

  G_OBJECT_CLASS (shell_blur_effect_parent_class)->dispose (object);
}

static void
shell_blur_effect_finalize (GObject *object)
{
  ShellBlurEffect *self = (ShellBlurEffect *)object;

  clear_framebuffers (self);

  g_clear_object (&self->actor_fb.pipeline);
  g_clear_object (&self->background_fb.pipeline);
  g_clear_object (&self->brightness_fb.pipeline);

  G_OBJECT_CLASS (shell_blur_effect_parent_class)->finalize (object);
}

static void
shell_blur_effect_get_property (GObject    *object,
                                guint       prop_id,
                                GValue     *value,
                                GParamSpec *pspec)
{
  ShellBlurEffect *self = SHELL_BLUR_EFFECT (object);

  switch (prop_id)
    {
    case PROP_RADIUS:
      g_value_set_int (value, self->radius);
      break;

    case PROP_BRIGHTNESS:
      g_value_set_float (value, self->brightness);
      break;

    case PROP_MODE:
      g_value_set_enum (value, self->mode);
      break;

    case PROP_CORNER_RADIUS:
      g_value_set_float (value, self->corner_radius);
      break;

    case PROP_FROZEN:
      g_value_set_boolean (value, self->frozen);
      break;

    default:
      G_OBJECT_WARN_INVALID_PROPERTY_ID (object, prop_id, pspec);
    }
}

static void
shell_blur_effect_set_property (GObject      *object,
                                guint         prop_id,
                                const GValue *value,
                                GParamSpec   *pspec)
{
  ShellBlurEffect *self = SHELL_BLUR_EFFECT (object);

  switch (prop_id)
    {
    case PROP_RADIUS:
      shell_blur_effect_set_radius (self, g_value_get_int (value));
      break;

    case PROP_BRIGHTNESS:
      shell_blur_effect_set_brightness (self, g_value_get_float (value));
      break;

    case PROP_MODE:
      shell_blur_effect_set_mode (self, g_value_get_enum (value));
      break;

    case PROP_CORNER_RADIUS:
      shell_blur_effect_set_corner_radius (self, g_value_get_float (value));
      break;

    default:
      G_OBJECT_WARN_INVALID_PROPERTY_ID (object, prop_id, pspec);
    }
}

static void
shell_blur_effect_class_init (ShellBlurEffectClass *klass)
{
  GObjectClass *object_class = G_OBJECT_CLASS (klass);
  ClutterActorMetaClass *meta_class = CLUTTER_ACTOR_META_CLASS (klass);
  ClutterEffectClass *effect_class = CLUTTER_EFFECT_CLASS (klass);

  object_class->dispose = shell_blur_effect_dispose;
  object_class->finalize = shell_blur_effect_finalize;
  object_class->get_property = shell_blur_effect_get_property;
  object_class->set_property = shell_blur_effect_set_property;

  meta_class->set_actor = shell_blur_effect_set_actor;
  meta_class->set_enabled = shell_blur_effect_set_enabled;

  effect_class->paint_node = shell_blur_effect_paint_node;

  properties[PROP_RADIUS] =
    g_param_spec_int ("radius", NULL, NULL,
                      0, G_MAXINT, 0,
                      G_PARAM_READWRITE | G_PARAM_STATIC_STRINGS | G_PARAM_EXPLICIT_NOTIFY);

  properties[PROP_BRIGHTNESS] =
    g_param_spec_float ("brightness", NULL, NULL,
                        0.f, 1.f, 1.f,
                        G_PARAM_READWRITE | G_PARAM_STATIC_STRINGS | G_PARAM_EXPLICIT_NOTIFY);

  properties[PROP_MODE] =
    g_param_spec_enum ("mode", NULL, NULL,
                       SHELL_TYPE_BLUR_MODE,
                       SHELL_BLUR_MODE_ACTOR,
                       G_PARAM_READWRITE | G_PARAM_STATIC_STRINGS | G_PARAM_EXPLICIT_NOTIFY);

  /**
   * ShellBlurEffect:corner-radius:
   *
   * turtle-shell: the radius of the rounded corners of the blurred area, in
   * the actor's coordinates (clamped to half its smaller side).
   */
  properties[PROP_CORNER_RADIUS] =
    g_param_spec_float ("corner-radius", NULL, NULL,
                        0.f, G_MAXFLOAT, 0.f,
                        G_PARAM_READWRITE | G_PARAM_STATIC_STRINGS | G_PARAM_EXPLICIT_NOTIFY);

  /**
   * ShellBlurEffect:frozen:
   *
   * turtle-shell: whether the last paint showed part of an earlier blur (the
   * actor was moving) instead of blurring what is beneath it. Not notified.
   */
  properties[PROP_FROZEN] =
    g_param_spec_boolean ("frozen", NULL, NULL,
                          FALSE,
                          G_PARAM_READABLE | G_PARAM_STATIC_STRINGS | G_PARAM_EXPLICIT_NOTIFY);

  g_object_class_install_properties (object_class, N_PROPS, properties);
}

static void
shell_blur_effect_init (ShellBlurEffect *self)
{
  self->mode = SHELL_BLUR_MODE_ACTOR;
  self->radius = 0;
  self->brightness = 1.f;

  self->actor_fb.pipeline = create_base_pipeline ();
  self->background_fb.pipeline = create_base_pipeline ();
  self->brightness_fb.pipeline = create_brightness_pipeline ();
  self->brightness_uniform =
    cogl_pipeline_get_uniform_location (self->brightness_fb.pipeline, "brightness");
  self->corner_radius_uniform =
    cogl_pipeline_get_uniform_location (self->brightness_fb.pipeline, "corner_radius");
  self->arrow_uniform =
    cogl_pipeline_get_uniform_location (self->brightness_fb.pipeline, "arrow");
  self->actor_size_uniform =
    cogl_pipeline_get_uniform_location (self->brightness_fb.pipeline, "actor_size");
  self->tex_rect_uniform =
    cogl_pipeline_get_uniform_location (self->brightness_fb.pipeline, "tex_rect");
}

ShellBlurEffect *
shell_blur_effect_new (void)
{
  return g_object_new (SHELL_TYPE_BLUR_EFFECT, NULL);
}

int
shell_blur_effect_get_radius (ShellBlurEffect *self)
{
  g_return_val_if_fail (SHELL_IS_BLUR_EFFECT (self), -1);

  return self->radius;
}

void
shell_blur_effect_set_radius (ShellBlurEffect *self,
                              int              radius)
{
  g_return_if_fail (SHELL_IS_BLUR_EFFECT (self));

  if (self->radius == radius)
    return;

  self->radius = radius;
  self->cache_flags &= ~BLUR_APPLIED;

  /* turtle-shell: nothing to blur */
  if (radius <= 0)
    clear_framebuffers (self);

  if (self->actor)
    clutter_effect_queue_repaint (CLUTTER_EFFECT (self));

  g_object_notify_by_pspec (G_OBJECT (self), properties[PROP_RADIUS]);
}

float
shell_blur_effect_get_brightness (ShellBlurEffect *self)
{
  g_return_val_if_fail (SHELL_IS_BLUR_EFFECT (self), -1);

  return self->brightness;
}

void
shell_blur_effect_set_brightness (ShellBlurEffect *self,
                                  float            brightness)
{
  g_return_if_fail (SHELL_IS_BLUR_EFFECT (self));

  if (self->brightness == brightness)
    return;

  self->brightness = brightness;
  self->cache_flags &= ~BLUR_APPLIED;

  if (self->actor)
    clutter_effect_queue_repaint (CLUTTER_EFFECT (self));

  g_object_notify_by_pspec (G_OBJECT (self), properties[PROP_BRIGHTNESS]);
}

ShellBlurMode
shell_blur_effect_get_mode (ShellBlurEffect *self)
{
  g_return_val_if_fail (SHELL_IS_BLUR_EFFECT (self), SHELL_BLUR_MODE_ACTOR);

  return self->mode;
}

void
shell_blur_effect_set_mode (ShellBlurEffect *self,
                            ShellBlurMode    mode)
{
  g_return_if_fail (SHELL_IS_BLUR_EFFECT (self));

  if (self->mode == mode)
    return;

  self->mode = mode;
  self->cache_flags &= ~BLUR_APPLIED;

  switch (mode)
    {
    case SHELL_BLUR_MODE_ACTOR:
      clear_framebuffer_data (&self->background_fb);
      self->background_valid = FALSE;
      break;

    case SHELL_BLUR_MODE_BACKGROUND:
    default:
      /* turtle-shell: only the actor mode paints the actor offscreen */
      clear_framebuffer_data (&self->actor_fb);
      self->cache_flags &= ~ACTOR_PAINTED;
      break;
    }

  if (self->actor)
    clutter_effect_queue_repaint (CLUTTER_EFFECT (self));

  g_object_notify_by_pspec (G_OBJECT (self), properties[PROP_MODE]);
}

float
shell_blur_effect_get_corner_radius (ShellBlurEffect *self)
{
  g_return_val_if_fail (SHELL_IS_BLUR_EFFECT (self), 0.f);

  return self->corner_radius;
}

void
shell_blur_effect_set_corner_radius (ShellBlurEffect *self,
                                     float            corner_radius)
{
  g_return_if_fail (SHELL_IS_BLUR_EFFECT (self));

  if (self->corner_radius == corner_radius)
    return;

  self->corner_radius = corner_radius;
  self->cache_flags &= ~BLUR_APPLIED;

  if (self->actor)
    clutter_effect_queue_repaint (CLUTTER_EFFECT (self));

  g_object_notify_by_pspec (G_OBJECT (self), properties[PROP_CORNER_RADIUS]);
}

/**
 * shell_blur_effect_set_arrow:
 * @self: a #ShellBlurEffect
 * @x: the middle of the arrow
 * @width: the width of its base
 * @height: its height, or 0 for no arrow
 *
 * turtle-shell: makes the blurred area a box with an arrow pointing down from
 * its bottom edge, in the actor's coordinates. The arrow is inside the actor:
 * the box (and its rounded corners) ends @height above the actor's bottom.
 */
void
shell_blur_effect_set_arrow (ShellBlurEffect *self,
                             float            x,
                             float            width,
                             float            height)
{
  g_return_if_fail (SHELL_IS_BLUR_EFFECT (self));

  if (self->arrow[0] == x &&
      self->arrow[1] == width &&
      self->arrow[2] == height)
    return;

  self->arrow[0] = x;
  self->arrow[1] = width;
  self->arrow[2] = height;
  self->cache_flags &= ~BLUR_APPLIED;

  if (self->actor)
    clutter_effect_queue_repaint (CLUTTER_EFFECT (self));
}

gboolean
shell_blur_effect_get_frozen (ShellBlurEffect *self)
{
  g_return_val_if_fail (SHELL_IS_BLUR_EFFECT (self), FALSE);

  return self->frozen;
}
