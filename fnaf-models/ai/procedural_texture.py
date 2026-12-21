import bpy,sys,math,bmesh
import numpy as np
from PIL import Image
im=Image.open('ref2_rgba.png').convert('RGBA'); a=np.array(im)[:,:,3]
ys,xs=np.where(a>128); x0,x1,y0,y1=xs.min(),xs.max(),ys.min(),ys.max(); W,H=im.size
print('bbox',x0,x1,y0,y1,W,H)
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath='fred_h3d.glb')
ob=[o for o in bpy.context.scene.objects if o.type=='MESH'][0]
me=ob.data
vs=np.array([v.co[:] for v in me.vertices]); 
# object world coords
mw=ob.matrix_world
wv=np.array([(mw@v.co)[:] for v in me.vertices])
mn=wv.min(0);mx=wv.max(0);print(mn,mx)
m=bpy.data.materials.new('p');m.use_nodes=True;nt=m.node_tree;nt.nodes.clear()
N=nt.nodes;L=nt.links
def n(t,**k):
    x=N.new(t)
    for kk,v in k.items(): setattr(x,kk,v)
    return x
out=n('ShaderNodeOutputMaterial');bs=n('ShaderNodeBsdfPrincipled')
tc=n('ShaderNodeTexCoord');sep=n('ShaderNodeSeparateXYZ');L.new(tc.outputs['Object'],sep.inputs[0])
def math_(op,a,b=None,c=None):
    x=n('ShaderNodeMath',operation=op)
    for i,v in enumerate((a,b,c)):
        if v is None: continue
        if isinstance(v,(int,float)): x.inputs[i].default_value=v
        else: L.new(v,x.inputs[i])
    return x.outputs[0]
X,Y,Z=sep.outputs
def smooth(v,e0,e1):
    mr=n('ShaderNodeMapRange');mr.inputs[1].default_value=e0;mr.inputs[2].default_value=e1;L.new(v,mr.inputs[0]);mr.clamp=True;mr.interpolation_type='SMOOTHSTEP';return mr.outputs[0]
def mixc(f,c1,c2):
    x=n('ShaderNodeMix',data_type='RGBA');L.new(f,x.inputs[0])
    for i,c in ((6,c1),(7,c2)):
        if isinstance(c,tuple): x.inputs[i].default_value=c
        else: L.new(c,x.inputs[i])
    return x.outputs[2]
# fur colour: orange with large-scale noise variation
nz=n('ShaderNodeTexNoise');nz.inputs[2].default_value=6;nz.inputs[3].default_value=5;L.new(tc.outputs['Object'],nz.inputs[0])
cr=n('ShaderNodeValToRGB');cr.color_ramp.elements[0].color=(0.3,0.11,0.015,1);cr.color_ramp.elements[1].color=(0.5,0.21,0.03,1);L.new(nz.outputs[0],cr.inputs[0])
col=cr.outputs[0]
# dark brown bands: shoulders/upper arm, thigh bands, via z sine on selected zones
band=math_('PINGPONG',math_('MULTIPLY',Z,9.0),1.0)
bm_=smooth(band,0.5,0.62)
bandmask=math_('MULTIPLY',bm_,smooth(math_('SUBTRACT',0.3,Z),0.0,0.05))  # only below chest-ish

# lighter belly/muzzle/ear/foot tan
tan=(0.6,0.36,0.14,1)
pads=math_('MULTIPLY',smooth(math_('SUBTRACT',-0.8,Z),0,0.08),1.0)
col=mixc(pads,col,tan)
# purple hat
hatm=math_('MULTIPLY',smooth(Z,0.84,0.87),smooth(math_('SUBTRACT',0.13,math_('ABSOLUTE',X)),0,0.02))
col=mixc(hatm,col,(0.18,0.05,0.35,1))
# bow tie
dz=math_('ABSOLUTE',math_('SUBTRACT',Z,0.245));dx=math_('ABSOLUTE',X)
bowm=math_('MULTIPLY',smooth(math_('SUBTRACT',0.035,dz),0,0.01),smooth(math_('SUBTRACT',0.12,dx),0,0.01))
bowm=math_('MULTIPLY',bowm,smooth(math_('MULTIPLY',Y,-1.0),0.02,0.08))
col=mixc(bowm,col,(0.4,0.12,0.6,1))
fr=smooth(math_('MULTIPLY',Y,-1.0),0.0,0.05)
ax=smooth(math_('SUBTRACT',0.17,math_('ABSOLUTE',X)),0,0.02)
def zb(z0,z1,f=0.01): return math_('MULTIPLY',smooth(math_('SUBTRACT',Z,z0),0,f),smooth(math_('SUBTRACT',z1,Z),0,f))
cav=math_('MULTIPLY',math_('MULTIPLY',zb(0.3,0.545),ax),fr)
col=mixc(cav,col,(0.03,0.025,0.03,1))
for z0,z1 in ((0.545,0.57),(0.285,0.31)):
    t=math_('MULTIPLY',math_('MULTIPLY',zb(z0,z1,0.004),ax),fr)
    col=mixc(t,col,(0.85,0.85,0.8,1))
# AO crevices -> dark metal
ao=n('ShaderNodeAmbientOcclusion');ao.inputs['Distance'].default_value=0.06;ao.samples=32;ao.inputs["Distance"].default_value=0.05
ao.only_local=True;aom=smooth(ao.outputs["AO"],0.0,0.18)
# muzzle tan, eyes
mz=math_('MULTIPLY',math_('MULTIPLY',smooth(math_('SUBTRACT',0.69,Z),0,0.02),smooth(math_('SUBTRACT',Z,0.56),0,0.02)),math_('MULTIPLY',smooth(math_('SUBTRACT',0.14,math_('ABSOLUTE',X)),0,0.02),smooth(math_('MULTIPLY',Y,-1.0),0.02,0.08)))
col=mixc(math_('MULTIPLY',mz,0.8),col,(0.62,0.34,0.12,1))
def eye(cx):
    d=math_('SQRT',math_('ADD',math_('POWER',math_('SUBTRACT',X,cx),2),math_('POWER',math_('SUBTRACT',Z,0.717),2)))
    return math_('MULTIPLY',smooth(math_('SUBTRACT',0.03,d),0,0.01),smooth(math_('MULTIPLY',Y,-1.0),0.02,0.08))
em=math_('MAXIMUM',eye(-0.065),eye(0.077))
col=mixc(em,col,(0.9,0.05,0.03,1))
pass
# fur bump
ns=n('ShaderNodeTexNoise');ns.inputs[2].default_value=300;ns.inputs[3].default_value=4;L.new(tc.outputs['Object'],ns.inputs[0])
bmp=n('ShaderNodeBump');bmp.inputs[0].default_value=0.04;L.new(ns.outputs[0],bmp.inputs[2])
L.new(col,bs.inputs[0])
bs.inputs['Roughness'].default_value=0.38;bs.inputs['Coat Weight'].default_value=0.4;bs.inputs['Coat Roughness'].default_value=0.15
L.new(bs.outputs[0],out.inputs[0])
me.materials.clear();me.materials.append(m)
bpy.ops.object.shade_smooth()
sc=bpy.context.scene;sc.view_settings.view_transform='Standard'
w=bpy.data.worlds.new('w');sc.world=w;w.use_nodes=True;w.node_tree.nodes['Background'].inputs[0].default_value=(0.5,0.5,0.5,1)
for loc,rot,e in [((3,-6,5),(0.9,0,0.45),2.5),((-5,-4,2),(1.2,0,-1.0),1)]:
    l=bpy.data.lights.new('s','SUN');l.energy=e;lo=bpy.data.objects.new('s',l);sc.collection.objects.link(lo);lo.rotation_euler=rot
c=bpy.data.cameras.new('c');c.type='ORTHO';co=bpy.data.objects.new('c',c);sc.collection.objects.link(co);sc.camera=co
c.ortho_scale=(mx[2]-mn[2])*1.1
cx=(mx[0]+mn[0])/2;cz=(mx[2]+mn[2])/2;cy=(mx[1]+mn[1])/2
sc.render.engine='CYCLES';sc.cycles.samples=24;sc.cycles.device='CPU'
sc.render.resolution_x=700;sc.render.resolution_y=1000
for name,loc,rot in [('f',(cx,-8,cz),(math.pi/2,0,0)),('34',(cx+4,-6,cz),(math.pi/2,0,0.6)),('b',(cx,8,cz),(math.pi/2,0,math.pi))]:
    co.location=loc;co.rotation_euler=rot
    sc.render.filepath=f'/tmp/claude-0/s/035781405928/scratchpad/t_{name}.png'
    bpy.ops.render.render(write_still=True)
bpy.ops.wm.save_as_mainfile(filepath='/tmp/claude-0/s/035781405928/scratchpad/fred_tex.blend')
