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
flow=np.load('flow.npy');uvl=me.uv_layers.new(name='proj')
for p in me.polygons:
    for li in p.loop_indices:
        v=wv[me.loops[li].vertex_index]
        px=x0+(v[0]-mn[0])/(mx[0]-mn[0])*(x1-x0); py=y0+(1-(v[2]-mn[2])/(mx[2]-mn[2]))*(y1-y0)
        ix=int(min(W-1,max(0,px)));iy=int(min(H-1,max(0,py)));fl=flow[iy,ix]
        px+=fl[0];py+=fl[1]
        u=px/W;t=1-py/H
        uvl.data[li].uv=(u,t)
img=bpy.data.images.load('/tmp/claude-0/s/035781405928/scratchpad/ref2_flat.png')
m=bpy.data.materials.new('p');m.use_nodes=True;nt=m.node_tree;nt.nodes.clear()
N=nt.nodes;L=nt.links
out=N.new('ShaderNodeOutputMaterial');bs=N.new('ShaderNodeBsdfPrincipled')
tx=N.new('ShaderNodeTexImage');tx.image=img;tx.extension='EXTEND'
uvn=N.new('ShaderNodeUVMap');uvn.uv_map='proj'
L.new(uvn.outputs[0],tx.inputs[0])
# facing factor from normal y (camera at -Y => normals with -y face camera)
geo=N.new('ShaderNodeNewGeometry');sep=N.new('ShaderNodeSeparateXYZ')
L.new(geo.outputs['Normal'],sep.inputs[0])
mp=N.new('ShaderNodeMapRange');mp.inputs[1].default_value=0.0;mp.inputs[2].default_value=-0.6;mp.inputs[3].default_value=0;mp.inputs[4].default_value=1
L.new(sep.outputs[1],mp.inputs[0])
mix=N.new('ShaderNodeMix');mix.data_type='RGBA'
mix.inputs[6].default_value=(0.5,0.27,0.08,1)
L.new(mp.outputs[0],mix.inputs[0]);L.new(tx.outputs[0],mix.inputs[7])
# fur noise
ns=N.new('ShaderNodeTexNoise');ns.inputs[2].default_value=400;ns.inputs[3].default_value=4
bm=N.new('ShaderNodeBump');bm.inputs[0].default_value=0.15
L.new(ns.outputs[0],bm.inputs[2])
L.new(mix.outputs[2],bs.inputs[0]);L.new(bm.outputs[0],bs.inputs['Normal'])
bs.inputs['Roughness'].default_value=0.8
L.new(bs.outputs[0],out.inputs[0])
me.materials.clear();me.materials.append(m)
bpy.ops.object.shade_smooth()
sc=bpy.context.scene
w=bpy.data.worlds.new('w');sc.world=w;w.use_nodes=True;w.node_tree.nodes['Background'].inputs[0].default_value=(0.5,0.5,0.5,1)
for loc,rot,e in [((3,-6,5),(0.9,0,0.45),5),((-5,-4,2),(1.2,0,-1.0),2)]:
    l=bpy.data.lights.new('s','SUN');l.energy=e;lo=bpy.data.objects.new('s',l);sc.collection.objects.link(lo);lo.rotation_euler=rot
c=bpy.data.cameras.new('c');c.type='ORTHO';co=bpy.data.objects.new('c',c);sc.collection.objects.link(co);sc.camera=co
c.ortho_scale=(mx[2]-mn[2])*1.1
cx=(mx[0]+mn[0])/2;cz=(mx[2]+mn[2])/2;cy=(mx[1]+mn[1])/2
sc.render.engine='CYCLES';sc.cycles.samples=40;sc.cycles.device='CPU'
sc.render.resolution_x=700;sc.render.resolution_y=1000
for name,loc,rot in [('f',(cx,-8,cz),(math.pi/2,0,0)),('34',(cx+4,-6,cz),(math.pi/2,0,0.6)),('b',(cx,8,cz),(math.pi/2,0,math.pi))]:
    co.location=loc;co.rotation_euler=rot
    sc.render.filepath=f'/tmp/claude-0/s/035781405928/scratchpad/t_{name}.png'
    bpy.ops.render.render(write_still=True)
bpy.ops.wm.save_as_mainfile(filepath='/tmp/claude-0/s/035781405928/scratchpad/fred_tex.blend')
